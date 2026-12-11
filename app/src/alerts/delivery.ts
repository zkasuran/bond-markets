import {
  ALERT_INBOX_PAGE_SIZE, isAlertCursor, MAX_ALERT_RECEIPTS, type AlertEntry, type AlertInbox, type AlertReceipt,
} from "./contracts";

interface DeliveryState {
  since: number;
  /** Live receipts may arrive out of order across rooms. Keep them until the inbox passes them. */
  ahead: number[];
}

interface DeliveryStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

type Present = (node: AlertReceipt) => Promise<boolean>;
const MAX_PAGES_PER_RUN = 3;

function readState(raw: string | null): DeliveryState {
  if (raw !== null) {
    try {
      const state = JSON.parse(raw) as Partial<DeliveryState> | null;
      if (isAlertCursor(state?.since) && Array.isArray(state.ahead) &&
        state.ahead.length <= MAX_ALERT_RECEIPTS && state.ahead.every(isAlertCursor)) {
        return { since: state.since, ahead: state.ahead };
      }
    } catch { /* Read the inbox again if local state was lost. */ }
  }
  return { since: 0, ahead: [] };
}

export function createAlertDelivery(storage: DeliveryStorage) {
  let pending = Promise.resolve();

  function update(scope: string, work: (state: DeliveryState, save: () => Promise<void>) => Promise<void>) {
    const key = `bond.alerts.inbox:${scope}`;
    const job = pending.then(async () => {
      const state = readState(await storage.getItem(key));
      await work(state, () => storage.setItem(key, JSON.stringify(state)));
    });
    pending = job.catch(() => {});
    return job;
  }

  return {
    receive(scope: string, { cursor, node }: AlertEntry, present: Present) {
      return update(scope, async (state, save) => {
        if (cursor <= state.since || state.ahead.includes(cursor) || state.ahead.length >= MAX_ALERT_RECEIPTS) return;
        if (!await present(node)) return;
        state.ahead.push(cursor);
        await save();
      });
    },
    poll(scope: string, inbox: (since: number) => Promise<AlertInbox>, present: Present) {
      return update(scope, async (state, save) => {
        for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
          const { entries, nextSince } = await inbox(state.since);
          for (const { cursor, node } of entries) {
            if (cursor <= state.since) continue;
            if (!state.ahead.includes(cursor) && !await present(node)) return;
            // Save each delivered entry so an interrupted run retries only what remains.
            state.since = cursor;
            state.ahead = state.ahead.filter((seen) => seen > cursor);
            await save();
          }
          if (entries.length < ALERT_INBOX_PAGE_SIZE || state.since !== nextSince) return;
        }
      });
    },
  };
}
