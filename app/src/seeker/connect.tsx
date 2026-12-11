import { Platform } from "react-native";
import { APP_IDENTITY, MWA_CHAIN } from "../solana/config";
import { useTokens } from "../theme";

export function isSeekerDevice(): boolean {
  return Platform.OS === "android" && Platform.constants?.Model === "Seeker";
}

function nativeSdk(): typeof import("@solana-mobile/seeker-connect-react-native") {
  // The SDK registers an Android-only view at import time.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("@solana-mobile/seeker-connect-react-native");
}

export function SeekerConnectOption({ disabled, onPress }: { disabled: boolean; onPress: () => void }) {
  const { scheme } = useTokens();
  if (!isSeekerDevice()) return null;
  const { SeekerConnectButton } = nativeSdk();
  return <SeekerConnectButton variant="connect" theme={scheme} enabled={!disabled} onPress={onPress}
    accessibilityRole="button" accessibilityLabel="Connect with Seeker" style={{ height: 56, alignSelf: "stretch" }} />;
}

export async function authorizeWithSeeker() {
  if (!isSeekerDevice()) throw new Error("Use Connect wallet on this device.");
  const { SeekerConnect } = nativeSdk();
  await SeekerConnect.configure({ identity: APP_IDENTITY, chain: MWA_CHAIN });
  const authorization = await SeekerConnect.connect();
  // The SDK's disconnect only forgets its local copy. Bond keeps the MWA token for binding,
  // payments and revocation. A later connect must not restore a token Bond disconnected.
  await SeekerConnect.disconnect();
  if (authorization.chain !== MWA_CHAIN || !authorization.authToken) {
    throw new Error("Connect the wallet on devnet and try again.");
  }
  return authorization;
}
