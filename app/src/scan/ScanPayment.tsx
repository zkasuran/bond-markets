import { useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { PaySheet } from "../components/thread/PaySheet";
import { Button } from "../components/ui/Button";
import { Txt } from "../components/ui/Text";
import { useWallet } from "../solana/store";
import { usdcMintForCluster } from "../solana/transaction-network";
import { useBond } from "../state/store";
import { useTokens } from "../theme";
import type { TransferRequest } from "./parse";

export function ScanPayment({ request, roomId }: { request: TransferRequest; roomId?: string }) {
  const router = useRouter();
  const { space } = useTokens();
  const rooms = useBond((s) => s.rooms);
  const wallet = useWallet((s) => s.connectedAddress);
  const [selected, select] = useState(roomId);
  const room = rooms.find(({ id }) => id === selected);

  if (!room) {
    return (
      <View style={{ gap: space[3] }}>
        <Txt variant="title">Choose a room for the receipt</Txt>
        {rooms.map(({ id, title }) => <Button key={id} title={title} variant="secondary" onPress={() => select(id)} />)}
        {!rooms.length ? <Button title="Go to Rooms to create a room" onPress={() => router.replace("/")} /> : null}
      </View>
    );
  }
  return (
    <PaySheet visible defaultRecipient="" request={request} selfAddress={wallet}
      onSubmit={async (to, amount, memo) => {
        const bond = useBond.getState();
        if (request.splToken !== usdcMintForCluster(bond.transactionCluster)) {
          throw new Error("The request uses a different token or network. Check Settings and scan it again.");
        }
        await bond.sendPayment(room.id, null, to, amount, memo);
      }}
      onClose={() => router.dismissTo({ pathname: "/room/[roomId]", params: { roomId: room.id } })}
    />
  );
}
