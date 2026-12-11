import { ulid } from "ulidx";
import { generateKeypair } from "@/identity/keys";
import { signNode } from "@/identity/sign";
import inboxContract from "../../../../server/test/contracts/alerts-inbox.json";
import { readAlertInbox, type AlertEntry, type AlertReceipt } from "../contracts";
import { createAlertDelivery } from "../delivery";
import { alertTokenLink, readAlertTokenLink } from "../links";

const first = readAlertInbox(inboxContract, 0).entries[0];
const receipt = (cursor: number): AlertEntry => {
  const { did, secretKey } = generateKeypair();
  const node: AlertReceipt = { ...first.node, id: ulid(cursor), author: { ...first.node.author, did } };
  node.sig = signNode(node, secretKey);
  return { cursor, node };
};
const second = receipt(first.cursor + 1);

function memory() {
  const entries = new Map<string, string>();
  return {
    async getItem(key: string) { return entries.get(key) ?? null; },
    async setItem(key: string, value: string) { entries.set(key, value); },
  };
}

function inbox(...entries: AlertEntry[]) {
  return jest.fn(async (since: number) => {
    const page = entries.filter((entry) => entry.cursor > since);
    return readAlertInbox({ entries: page, nextSince: page.at(-1)?.cursor ?? since }, since);
  });
}

it("catches older alerts from other rooms without repeating a live receipt or a previous task run", async () => {
  const storage = memory();
  const live = createAlertDelivery(storage);
  const present = jest.fn(async () => true);
  await live.receive("device", second, present);

  const fetchInbox = inbox(first, second);
  await createAlertDelivery(storage).poll("device", fetchInbox, present);
  await createAlertDelivery(storage).poll("device", fetchInbox, present);
  await live.receive("device", first, present);

  expect(fetchInbox.mock.calls).toEqual([[0], [second.cursor]]);
  expect(present.mock.calls).toEqual([[second.node], [first.node]]);
});

it("saves partial progress and retries a receipt that did not display", async () => {
  const storage = memory();
  const fetchInbox = inbox(first, second);
  const present = jest.fn(async () => true).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("Not scheduled"));
  await expect(createAlertDelivery(storage).poll("device", fetchInbox, present)).rejects.toThrow("Not scheduled");
  await createAlertDelivery(storage).poll("device", fetchInbox, present);
  expect(fetchInbox.mock.calls).toEqual([[0], [first.cursor]]);
  expect(present.mock.calls).toEqual([[first.node], [second.node], [second.node]]);
});

it("serializes overlapping deliveries and keeps each device's cursor independent", async () => {
  const delivery = createAlertDelivery(memory());
  const fetchInbox = inbox(first);
  const present = jest.fn(async () => true);
  await Promise.all([
    delivery.poll("one", fetchInbox, present),
    delivery.receive("one", first, present),
    delivery.poll("one", fetchInbox, present),
    delivery.poll("two", fetchInbox, present),
  ]);
  expect(fetchInbox.mock.calls).toEqual([[0], [first.cursor], [0]]);
  expect(present).toHaveBeenCalledTimes(2);
});

it("uses the receipt cursor even when the Lamport clock is ahead and rejects inconsistent pages", () => {
  expect(second.node.lamport).not.toBe(second.cursor);
  expect(readAlertInbox({ entries: [second], nextSince: second.cursor }, 0).entries).toEqual([second]);
  expect(() => readAlertInbox({ entries: [second], nextSince: second.cursor + 1 }, 0)).toThrow("unreadable alert data");
  expect(() => readAlertInbox({ entries: [second, first], nextSince: second.cursor }, 0)).toThrow("unreadable alert data");
  const changed = { ...first, node: { ...first.node, payload: { ...first.node.payload, threshold: "999" } } };
  expect(() => readAlertInbox({ entries: [changed], nextSince: first.cursor }, 0)).toThrow("unreadable alert data");
});

it("round-trips a token deep link without allowing its room to add route parameters", () => {
  const address = first.node.payload.token;
  const room = "Crew #1 / 東京?side=up&x=y";
  const link = alertTokenLink(address, room);
  expect(link).toBe(`bondmarkets://token/${address}?room=Crew%20%231%20%2F%20%E6%9D%B1%E4%BA%AC%3Fside%3Dup%26x%3Dy`);
  expect(readAlertTokenLink(link)).toEqual({ pathname: "/token/[address]", params: { address, room } });
  for (const bad of [link + "&extra=1", link + "?room=other", link?.replace("bondmarkets:", "https:"),
    link?.replace("/token/", "/join/"), `bondmarkets://token/${address}?room=%ZZ`, "bondmarkets://token/not-a-mint?room=crew"]) {
    expect(readAlertTokenLink(bad)).toBeNull();
  }
  expect(alertTokenLink(address, "room\nname")).toBeNull();
});
