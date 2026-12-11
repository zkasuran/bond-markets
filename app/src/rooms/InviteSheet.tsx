import { useMemo, useRef, useState } from "react";
import { Modal, ScrollView, Share, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { createQrCodeSvg } from "@wallet-ui/core";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { useBond, type Room } from "@/state/store";
import { useTokens } from "@/theme";
import type { IssuedInvite } from "./invite-api";
import { inviteLinks } from "./invite-links";

function ShareInvite({ invite }: { invite: IssuedInvite }) {
  const { c, space } = useTokens();
  const { native, web } = inviteLinks(invite);
  const qr = useMemo(() => createQrCodeSvg(native), [native]);
  const [manualLink, setManualLink] = useState("");
  const share = (link: string) => {
    void Share.share({ message: link }).catch(() => setManualLink(link));
  };
  return (
    <View style={{ gap: space[3] }}>
      <View accessible accessibilityRole="image" accessibilityLabel="Room invite QR code" style={{ alignItems: "center" }}>
        <SvgXml xml={qr} width={220} height={220} />
      </View>
      <Txt variant="body">Scan in Bond Markets or send a link. {invite.maxUses === 1 ? "One person can join." : `Up to ${invite.maxUses} people can join.`}</Txt>
      <Txt variant="caption" muted>Expires {new Date(invite.expiresAt).toLocaleString()}</Txt>
      <Button title="Share link" onPress={() => share(web)} />
      <Button title="Share app link" variant="secondary" onPress={() => share(native)} />
      {manualLink ? <Txt variant="caption" color={c.text} selectable>Copy this invite: {manualLink}</Txt> : null}
    </View>
  );
}

function InviteSheet({ room, close }: { room: Room; close: () => void }) {
  const { c, space, radius } = useTokens();
  const [uses, setUses] = useState(1);
  const [invite, setInvite] = useState<IssuedInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const creating = useRef(false);
  async function issue() {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError("");
    try { setInvite(await useBond.getState().inviteToRoom(room.id, uses)); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not create the invite. Try again."); }
    finally { creating.current = false; setBusy(false); }
  }
  return (
    <Modal visible transparent onRequestClose={close}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
        <SafeAreaView accessibilityViewIsModal edges={["bottom"]} style={{ maxHeight: "90%", backgroundColor: c.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}>
          <ScrollView contentContainerStyle={{ padding: space[5], gap: space[3] }}>
            <Txt variant="label" accessibilityRole="header" color={c.brand}>Room invite</Txt>
            <Txt variant="title">{room.title}</Txt>
            {room.skrOnly ? <Txt variant="caption" color={c.brand}>SKR holders only</Txt> : null}
            {invite ? <ShareInvite invite={invite} /> : <>
              <Txt variant="body" muted>Choose how many people can join. Your link and QR code expire after 24 hours.</Txt>
              <View style={{ flexDirection: "row", gap: space[2] }}>
                {[1, 5].map((n) => <Button key={n} title={n === 1 ? "1 person" : "5 people"} style={{ flex: 1 }}
                  variant={uses === n ? "primary" : "secondary"} selected={uses === n} disabled={busy} onPress={() => setUses(n)} />)}
              </View>
              {error ? <Txt variant="caption" color={c.tampered}>{error}</Txt> : null}
              <Button title="Create invite" onPress={issue} loading={busy} />
            </>}
            <Button title="Close" variant="ghost" onPress={close} />
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

export function InvitePeople({ room }: { room: Room }) {
  const owner = useBond((s) => s.members[room.id]?.some((m) => m.did === s.identity?.did && m.role === "owner"));
  const [open, setOpen] = useState(false);
  if (!owner) return null;
  return <>
    <Button title="Invite people" variant="secondary" onPress={() => setOpen(true)} />
    {open ? <InviteSheet room={room} close={() => setOpen(false)} /> : null}
  </>;
}
