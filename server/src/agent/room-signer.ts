import { serverRoomAuthor } from "../rooms/signed-node.js";

export function createRoomSigner(agent: "alerts" | "scout") {
  // Isolate the agent identity from session MACs and from payment wallets.
  return serverRoomAuthor(agent === "alerts" ? "Bond Alerts" : "Scout", `bond:${agent}:ed25519:v1`);
}
