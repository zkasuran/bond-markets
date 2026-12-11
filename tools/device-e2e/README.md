# Run Bond Markets on Android

Build a standalone x86_64 APK in a clean checkout. The test uses Android SDK 35 for the AVD, the SDK and NDK versions from the Expo prebuild, JDK 17, Node 22 and Python 3.11 or later. Install the app and server dependencies first. Set `ANDROID_HOME` and `JAVA_HOME`. The hardware profile `bond-mafia-35` must be available to the Android emulator.

```sh
export DEVICE_RUN_DIR="$(mktemp -d)"
bash tools/device-e2e/build-apk.sh
python3 tools/device-e2e/run.py --apk "$DEVICE_RUN_DIR/bond-markets.apk" --out "$DEVICE_RUN_DIR/evidence"
```

The build generates a test signing certificate and embeds the loopback gateway in the APK. `DEVICE_GRADLE` can point to an installed copy of the wrapper's Gradle version. `GRADLE_RO_DEP_CACHE` can point to an existing dependency cache. The runner downloads the [Solana Mobile Fake Wallet v1 release](https://github.com/solana-mobile/mobile-wallet-adapter/releases/tag/%40solana-mobile%2Fwallet-standard-mobile%400.7.2) and checks its SHA-256. Supply `--wallet-apk FILE` to reuse that download.

The runner boots the AVD hardware profile with empty storage and its own adb server. It checks `/health` from Android through `10.0.2.2`. An adb reverse tunnel carries the signed device session over loopback. The local Bond server serves the recorded Coingecko responses through its usual authenticated routes.

The default run uses a fresh fixture blockhash. Add `--read-devnet` for a device run against a current public devnet blockhash. This mode checks the genesis hash at signing and checks the blockhash is still valid after signature verification. These three reads are the fixture server's only requests to Solana devnet.

Fake Wallet signs the transaction through Mobile Wallet Adapter on `solana:devnet`. Its **Simulate submitted** action returns the signature. The fixture server independently rebuilds the memo and checks the Ed25519 signature. The receipt remains pending. The test also creates a room alert, backgrounds Bond, crosses its threshold with two recorded prices and expedites the app's scheduled Android worker. The final widget check reads a JUP price from the Pixel home screen.

Open `evidence/README.md` for the steps and screenshots. `results.json` includes the APK hashes. `signed-call.json` contains the public call, serialized message, blockhash and signature. The runner exits nonzero on a failed check and stops its server, emulator and adb process.
