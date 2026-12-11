import type * as Config from "../config";

jest.mock("@solana/web3.js", () => ({ Connection: jest.fn() }));

test.each([
  [undefined, "https://api.devnet.solana.com"],
  ["http://127.0.0.1:8080/device-rpc", "http://127.0.0.1:8080/device-rpc"],
])("devnet RPC %s leaves the mainnet read endpoint separate", (override, expected) => {
  const saved = process.env.EXPO_PUBLIC_SOLANA_DEVNET_RPC;
  try {
    if (override === undefined) delete process.env.EXPO_PUBLIC_SOLANA_DEVNET_RPC;
    else process.env.EXPO_PUBLIC_SOLANA_DEVNET_RPC = override;
    jest.isolateModules(() => {
      const { getConnection, MWA_CHAIN } = jest.requireActual<typeof Config>("../config");
      const { Connection } = jest.requireMock("@solana/web3.js");
      getConnection();
      expect(Connection).toHaveBeenLastCalledWith(expected, "confirmed");
      getConnection("mainnet-beta");
      expect(Connection).toHaveBeenLastCalledWith("https://api.mainnet-beta.solana.com", "confirmed");
      expect(MWA_CHAIN).toBe("solana:devnet");
    });
  } finally {
    if (saved === undefined) delete process.env.EXPO_PUBLIC_SOLANA_DEVNET_RPC;
    else process.env.EXPO_PUBLIC_SOLANA_DEVNET_RPC = saved;
  }
});
