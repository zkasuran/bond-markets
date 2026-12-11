import { allowBearer, bondGatewayBaseUrl, getStreamingFetch, joinUrl } from "../bridge/net";
import { invalidateSession, sessionToken, type SessionSigner } from "../bridge/session";
import { alertRecord, isAlertCondition, isAlertRoom, isAlertRuleId } from "../model/alert";
import {
  invalidAlertResponse, isAlertCursor, MAX_ALERT_RULES, readAlertInbox, readAlertRule, type AlertInput,
} from "./contracts";

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const OFFLINE = "Could not reach Bond. Check your connection and try again.";

export function isAlertGateway(baseUrl: string): boolean {
  return /^https?:\/\/[^/\\@?#\s]+(?:\/[^\\@?#\s]*)?\/v1$/i.test(baseUrl) && allowBearer(baseUrl);
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw invalidAlertResponse();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (!/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) throw invalidAlertResponse();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw invalidAlertResponse();
      text += decoder.decode(chunk.value, { stream: true });
    }
    if (signal.aborted) throw new Error(OFFLINE);
    try { return JSON.parse(text + decoder.decode()); }
    catch { throw invalidAlertResponse(); }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

const STATUS_ERRORS: Partial<Record<number, string>> = {
  400: "Check the room and threshold then try again.",
  401: "Could not open a Bond session. Try again.",
  403: "Join the room on this device before setting alerts.",
  404: "This alert was already removed. Refresh your alerts.",
  429: "Alert limit reached. Remove an alert or try again shortly.",
};

export function createAlertClient(signer: SessionSigner, baseUrl = bondGatewayBaseUrl()) {
  const gateway = baseUrl.trim().replace(/\/+$/, "");

  async function request(path: string, method = "GET", body?: AlertInput) {
    if (!isAlertGateway(gateway)) throw new Error("Check the Bond server address and try again.");
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    async function send(token: string | undefined) {
      if (signal.aborted) throw new Error(OFFLINE);
      if (!token) throw new Error(STATUS_ERRORS[401]);
      const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
      if (body) headers["content-type"] = "application/json";
      return getStreamingFetch()(joinUrl(gateway, `alerts${path}`), {
        method, headers, body: body && JSON.stringify(body), signal,
      }).catch(() => { throw new Error(OFFLINE); });
    }

    try {
      let token = await sessionToken(gateway, signer);
      let response = await send(token);
      if (response.status === 401) {
        void response.body?.cancel().catch(() => {});
        invalidateSession(token);
        token = await sessionToken(gateway, signer);
        response = await send(token);
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401) invalidateSession(token);
        throw new Error(STATUS_ERRORS[response.status] ?? OFFLINE);
      }
      return alertRecord(await readJson(response, signal));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async list(room: string) {
      if (!isAlertRoom(room)) throw new Error("Choose a room to see alerts.");
      const result = await request(`?room=${encodeURIComponent(room)}`);
      if (!Array.isArray(result?.rules) || result.rules.length > MAX_ALERT_RULES) throw invalidAlertResponse();
      const rules = result.rules.map(readAlertRule);
      if (rules.some((rule) => rule.room !== room)) throw invalidAlertResponse();
      return rules;
    },
    async create(input: AlertInput) {
      if (!isAlertRoom(input.room) || !isAlertCondition(input)) throw new Error("Check the alert settings and try again.");
      const { room, token, kind, threshold, windowMinutes } = input;
      const result = await request("", "POST", { room, token, kind, threshold, windowMinutes });
      const rule = readAlertRule(result?.rule);
      if (rule.room !== room || rule.token !== token || rule.kind !== kind || rule.threshold !== threshold ||
        rule.windowMinutes !== windowMinutes) throw invalidAlertResponse();
      return rule;
    },
    async remove(id: string) {
      if (!isAlertRuleId(id)) throw invalidAlertResponse();
      if ((await request(`/${encodeURIComponent(id)}`, "DELETE"))?.deleted !== true) throw invalidAlertResponse();
    },
    async inbox(since: number) {
      if (!isAlertCursor(since)) throw invalidAlertResponse();
      return readAlertInbox(await request(`/inbox?since=${since}`), since);
    },
  };
}
