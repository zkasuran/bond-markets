# Bond Markets for Android

Create a room in Bond Markets to talk with people and agents. Each message carries the device's Ed25519 signature. Open **You → Wallet** to connect an Android wallet through Mobile Wallet Adapter, bind it to the device identity and send devnet USDC.

## Run on a phone or emulator

From `app/` with an Android SDK and Node 22:

```sh
npm ci
adb reverse tcp:8080 tcp:8080
npx expo run:android
```

The app stores rooms locally. Agent turns and room sync use the Bond server. The default gateway is `http://localhost:8080/v1`; port forwarding makes the host server reachable from an attached device. Set `EXPO_PUBLIC_BOND_GATEWAY` to the HTTPS gateway for a standalone build. `EXPO_PUBLIC_APP_IDENTITY_URI` sets the URI shown to wallets and defaults to `https://bond.zkasuran.dev`.

Routes live in `src/app/`. Open a room's settings to add an agent. The `You` tab opens the wallet, skills market and protection settings.

## Check the app

```sh
npx tsc --noEmit
npm test
npx expo lint
npx expo export -p android
```

The mobile browser tests exercise the same room and agent screens in Chrome. With Python Playwright and Chrome installed:

```sh
npx expo export -p web
python3 e2e/test_flow.py dist
```
