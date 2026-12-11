// Self-contained wallet store. Separate from the main Bond engine store (state/store.ts) on
// purpose: wallet state is Android-only and optional, so it lives on its own and the rest of
// the app does not depend on it. Holds the connected address, the MWA auth token and the
// identity binding. Actions wrap solana/wallet.ts and solana/binding.ts and never throw:
// failures land in `error` so the UI can show them.
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { create } from "zustand";
import {
  connectWallet,
  disconnectWallet,
  isWalletAvailable,
  reauthorize,
  setSessionRenewedListener,
  type WalletConnection,
} from "./wallet";
import { bindWalletToIdentity, loadBinding, type WalletBinding } from "./binding";
import { loadOrCreateIdentity } from "../identity/storage";
import { requireAuth } from "../protection/gate";
import { isWalletCancelled, walletIssueMessage } from "./wallet-errors";

// The MWA session (account + auth token) is cached so a restart does not leave the UI
// looking connected while every signing call fails for want of a token. MWA's guidance is
// to keep the auth token and reauthorize with it. Native only: MWA does not run on web.
const SESSION_KEY = "bond.wallet.session";

interface StoredSession {
  address: string;
  addressBase64: string;
  authToken: string;
  label: string | null;
  walletUriBase?: string;
}

async function saveSession(session: StoredSession | null): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    if (session) await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
    else await SecureStore.deleteItemAsync(SESSION_KEY);
  } catch {
    // Best effort: an uncached session only means the user reconnects after a restart.
  }
}

export async function loadSession(): Promise<StoredSession | null> {
  if (Platform.OS === "web") return null;
  try {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredSession>;
    if (typeof v.address !== "string" || typeof v.addressBase64 !== "string" || typeof v.authToken !== "string") {
      return null;
    }
    return { address: v.address, addressBase64: v.addressBase64, authToken: v.authToken, label: v.label ?? null,
      walletUriBase: typeof v.walletUriBase === "string" ? v.walletUriBase : undefined };
  } catch {
    return null;
  }
}

function errorMessage(e: unknown): string {
  return String((e as Error)?.message ?? e);
}

export interface WalletStoreState {
  /** True only on Android, where MWA can run. The UI degrades gracefully elsewhere. */
  available: boolean;
  connecting: boolean;
  connectedAddress: string | null;
  addressBase64: string | null;
  authToken: string | null;
  walletUriBase?: string;
  label: string | null;
  binding: WalletBinding | null;
  error: string | null;

  connect: (method?: "mwa" | "seeker") => Promise<WalletConnection | null>;
  disconnect: () => Promise<void>;
  reconnect: () => Promise<void>;
  bindIdentity: (did: string, options?: { chooseNewWallet: boolean }) => Promise<WalletBinding | null>;
  loadStoredBinding: (did: string) => Promise<void>;
  /** Restore the cached MWA session at startup. Safe to call more than once. */
  restoreSession: () => Promise<void>;
  clearError: () => void;
}

export const useWallet = create<WalletStoreState>((set, get) => ({
  available: isWalletAvailable(),
  connecting: false,
  connectedAddress: null,
  addressBase64: null,
  authToken: null,
  label: null,
  binding: null,
  error: null,

  connect: async (method) => {
    if (get().connecting) return null;
    if (!isWalletAvailable()) {
      set({ error: "Wallet is Android-only. Connect a Seeker wallet on an Android device." });
      return null;
    }
    set({ connecting: true, error: null });
    try {
      const conn = await connectWallet(method);
      // If this identity is already bound to a wallet, a connect that returns a different
      // account must not be seated as "you". Reject it rather than silently adopt it.
      const bound = get().binding;
      if (bound && bound.walletAddress !== conn.address) {
        set({
          connecting: false,
          error: "This wallet does not match your bound identity. Connect the bound wallet or rebind in Settings.",
        });
        return null;
      }
      set({
        connectedAddress: conn.address,
        addressBase64: conn.addressBase64,
        authToken: conn.authToken,
        walletUriBase: conn.walletUriBase,
        label: conn.label ?? null,
        connecting: false,
      });
      await saveSession({ ...conn, label: conn.label ?? null });
      return conn;
    } catch (e) {
      const error = isWalletCancelled(e)
        ? "Wallet connection cancelled. Tap Connect wallet to try again."
        : walletIssueMessage(e) ?? "Could not connect the wallet. Open it then try again.";
      set({ connecting: false, error });
      return null;
    }
  },

  disconnect: async () => {
    if (get().connecting) return;
    set({ connecting: true });
    const token = get().authToken;
    if (token) {
      try {
        await disconnectWallet(token, get().walletUriBase);
      } catch {
        // Deauthorize is best-effort. Clear local state regardless.
      }
    }
    set({
      connectedAddress: null,
      addressBase64: null,
      authToken: null,
      walletUriBase: undefined,
      label: null,
    });
    await saveSession(null);
    set({ connecting: false });
  },

  reconnect: async () => {
    const { authToken: token, connecting } = get();
    if (!token || connecting || !isWalletAvailable()) return;
    set({ connecting: true, error: null });
    try {
      const conn = await reauthorize(token, get().walletUriBase);
      await saveSession({ ...conn, label: conn.label ?? null });
      set({
        connectedAddress: conn.address,
        addressBase64: conn.addressBase64,
        authToken: conn.authToken,
        walletUriBase: conn.walletUriBase,
        label: conn.label ?? null,
        connecting: false,
      });
    } catch (e) {
      set({ connecting: false, error: errorMessage(e) });
    }
  },

  bindIdentity: async (did, options) => {
    const { connectedAddress, addressBase64, authToken, label, walletUriBase, connecting } = get();
    if (connecting) return null;
    const chooseNewWallet = options?.chooseNewWallet === true;
    set({ connecting: true, error: null });
    try {
      // Only this device can bind its own did. Load the device identity and refuse a did
      // that is not its own, so a bind always counter-signs with a key we actually hold.
      const self = await loadOrCreateIdentity();
      if (self.identity.did !== did) {
        set({ error: "Can only bind this device's own identity." });
        return null;
      }
      if (chooseNewWallet) {
        const auth = await requireAuth("unlockKey", { reason: "rebind your wallet" });
        if (!auth.ok) throw new Error(auth.outcome === "no_pin"
          ? "Set a PIN in Protection to approve a new wallet."
          : "Wallet rebind was not approved. Try again when ready.");
      }
      const connection: WalletConnection | undefined =
        !chooseNewWallet && connectedAddress && addressBase64 && authToken
          ? { address: connectedAddress, addressBase64, authToken, label: label ?? undefined, walletUriBase }
          : undefined;
      const { binding, connection: bound } = await bindWalletToIdentity(did, self.secretKey, connection, { allowRebind: chooseNewWallet });
      // Persist the full session the bind signed with, not just the address, so the UI does
      // not show "connected" over a null token that the next signing call would replay.
      set({
        binding,
        connectedAddress: bound.address,
        addressBase64: bound.addressBase64,
        authToken: bound.authToken,
        walletUriBase: bound.walletUriBase,
        label: bound.label ?? null,
      });
      await saveSession({ ...bound, label: bound.label ?? null });
      return binding;
    } catch (e) {
      set({ error: errorMessage(e) });
      return null;
    } finally {
      set({ connecting: false });
    }
  },

  loadStoredBinding: async (did) => {
    const previous = get().binding;
    // Restore the cached MWA session first, so "connected" always carries a usable token.
    await get().restoreSession();
    try {
      const binding = await loadBinding(did);
      if (get().binding === previous) {
        // A binding is proof of past ownership, not a live session: it never fills in
        // connectedAddress on its own, or the UI would offer actions it cannot sign.
        set({ binding });
      }
    } catch {
      // Secure storage is unavailable on this platform. Leave state untouched.
    }
  },

  restoreSession: async () => {
    const session = await loadSession();
    if (session && !get().authToken) {
      set({
        connectedAddress: session.address,
        addressBase64: session.addressBase64,
        authToken: session.authToken,
        walletUriBase: session.walletUriBase,
        label: session.label,
      });
    }
  },

  clearError: () => set({ error: null }),
}));

// When a signing call had to re-authorize because the wallet dropped the old token, adopt
// the new session so the next call does not hit the same dead token.
setSessionRenewedListener((conn) => {
  useWallet.setState({
    connectedAddress: conn.address,
    addressBase64: conn.addressBase64,
    authToken: conn.authToken,
    walletUriBase: conn.walletUriBase,
    label: conn.label ?? null,
  });
  void saveSession({ ...conn, label: conn.label ?? null });
});
