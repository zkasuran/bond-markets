const { withAndroidManifest, withMainApplication } = require("expo/config-plugins");

// Mobile Wallet Adapter discovery on Android 11+ depends on the app declaring that
// it will query for wallet apps handling the solana-wallet scheme. Without this
// <queries> entry, package visibility hides every wallet and MWA cannot connect.
// Continuous Native Generation rewrites android/ on each prebuild, so this has to be
// a config plugin rather than a hand edit to the manifest.
const SOLANA_WALLET_SCHEME = "solana-wallet";

module.exports = function withSolanaWalletQueries(config) {
  // The RPC client uses native HTTP and room sync uses native WebSockets. Both
  // start at configured origins. Keep a redirect from moving their traffic elsewhere.
  config = withMainApplication(config, (cfg) => {
    const src = cfg.modResults.contents;
    const anchor = /^([ \t]*)super\.onCreate\(\)[ \t]*$/m;
    const marker = "// Bond native transport origins";
    if (src.includes(marker)) return cfg;
    if (cfg.modResults.language !== "kt" || !anchor.test(src)) {
      throw new Error("Could not install the Bond transport policy in MainApplication.onCreate");
    }
    cfg.modResults.contents = src.replace(anchor, (match, indent) => [match, marker,
      "val bondTransport = com.facebook.react.modules.network.CustomClientBuilder { client ->",
      "  client.followRedirects(false).followSslRedirects(false)",
      "}",
      "com.facebook.react.modules.network.NetworkingModule.setCustomClientBuilder(bondTransport)",
      "com.facebook.react.modules.websocket.WebSocketModule.setCustomClientBuilder(bondTransport)",
    ].join(`\n${indent}`));
    return cfg;
  });
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest.queries = manifest.queries || [];

    const alreadyDeclared = manifest.queries.some((q) =>
      (q.intent || []).some((intent) =>
        (intent.data || []).some(
          (d) => d && d.$ && d.$["android:scheme"] === SOLANA_WALLET_SCHEME,
        ),
      ),
    );

    if (!alreadyDeclared) {
      manifest.queries.push({
        intent: [
          {
            action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
            category: [
              { $: { "android:name": "android.intent.category.BROWSABLE" } },
            ],
            data: [{ $: { "android:scheme": SOLANA_WALLET_SCHEME } }],
          },
        ],
      });
    }

    return cfg;
  });
};
