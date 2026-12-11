import issued from "../../../../server/test/contracts/room-invite.json";
import { inviteLinks, inviteParams, joinRoute, parseInviteLink } from "../invite-links";

const { roomId, token } = issued;
const link = { roomId, token };
const { native, web } = inviteLinks(link);

it("round trips the server's room and signed token through both share links and Expo params", () => {
  expect(native).toBe(`bondmarkets://join/${roomId}?t=${token}`);
  expect(web).toMatch(/^https:\/\//);
  expect(parseInviteLink(native)).toEqual(link);
  expect(parseInviteLink(` ${web}\n`)).toEqual(link);
  expect(joinRoute(link)).toEqual({ pathname: "/join/[room]", params: { room: roomId, t: token } });
});

it.each([
  native.replace("bondmarkets:", "other:"), web.replace(/^https:\/\/[^/]+/, "https://unrelated.example"),
  web.replace("/join/", "@elsewhere.example/join/"), web.replace("https:", "http:"),
  native.replace(roomId, "..%2Froom"), native.replace("?t=", "?other="), `${web}&t=${token}`,
  `${native}#fragment`, native.replace(token, "a/b"), "", "a".repeat(513),
])("drops malformed or foreign QR input %#", (raw) => expect(parseInviteLink(raw)).toBeNull());

it("rejects repeated router params", () => {
  expect(inviteParams([roomId, roomId], token)).toBeNull();
  expect(inviteParams(roomId, [token, token])).toBeNull();
});
