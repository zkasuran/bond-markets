# Publish Bond Markets to the Solana dApp Store

The Android release is Bond Markets 2.0.0 with versionCode 2 and package `com.zkasuran.bondmarkets`. Use the same package and signing key for updates. Increase `android.versionCode` in `app/app.json` for every upload.

## Build and verify the APK

Deploy the gateway and wallet identity site over HTTPS using [the server deploy guide](DEPLOY.md). From the repository root, set `DOMAIN` to that public hostname. Use a dedicated Android release keystore stored outside the repository. Export its absolute path as `BOND_KEYSTORE` and supply `BOND_KEYSTORE_PASSWORD` from your secret store. Set `BOND_KEYSTORE_ALIAS` if the alias differs from `bond`. Use the same password for the keystore and key entry.

With the JDK and Android SDK on your build machine, run:

```bash
export EXPO_PUBLIC_APP_IDENTITY_URI="https://${DOMAIN:?Set the public hostname}"
export EXPO_PUBLIC_BOND_GATEWAY="$EXPO_PUBLIC_APP_IDENTITY_URI/v1"
npm --prefix app run android:release

APK=app/android/app/build/outputs/apk/release/app-release.apk
apksigner verify --print-certs "$APK"
aapt2 dump badging "$APK" | grep -E '^(package|native-code):'
```

The release command regenerates `app/android/` and requires the signing environment before it starts a build. Use `apksigner` and `aapt2` from the Android SDK Build Tools. Check that the package line matches the release above and that the native architectures include `arm64-v8a`. The store accepts APKs up to 2 GB.

## Bind the wallet identity to the APK

Format the public signing certificate digest from the APK as colon-separated hex:

```bash
apksigner verify --print-certs "$APK" \
  | awk '/^Signer #1 certificate SHA-256 digest: / { print toupper($NF) }' \
  | sed -E 's/(..)/\1:/g; s/:$//'
```

Set `ANDROID_CERT_SHA256` to that value in the deployed server environment and restart the service. The server defaults to `com.zkasuran.bondmarkets`. If `ANDROID_PACKAGE` is already set on the host, set it to the same package. Fetch the file from the exact origin used by `EXPO_PUBLIC_APP_IDENTITY_URI`:

```bash
curl --fail --silent --show-error --dump-header - \
  "$EXPO_PUBLIC_APP_IDENTITY_URI/.well-known/assetlinks.json"
```

Expect a direct HTTP 200 with `Content-Type: application/json`. Check that the statement names `com.zkasuran.bondmarkets` and the fingerprint printed from the APK. Install that APK, connect with a Mobile Wallet Adapter wallet and sign a call on devnet. On a Seeker, also verify the Connect with Seeker flow.

## Prepare the listing

Use [the listing config](../dapp-store/listing.json) for the package, app name, short description, long description and What's New. Its paths are relative to `dapp-store/`.

| Asset | File | Size |
| --- | --- | --- |
| App icon | `assets/icon.png` | 512 x 512, opaque PNG |
| Banner | `assets/banner.png` | 1200 x 600 |
| Feature graphic for promotion | `assets/feature-graphic.png` | 1024 x 500 |

Use the four screenshot slots in the order given in the config. Capture the actual Android app in a demo room and use four 1080 x 1920 PNG files, each under 3 MB. The [listing guidelines](https://docs.solanamobile.com/dapp-store/listing-page-guidelines) accept four to eight previews with matching dimensions.

For example, after opening the first scene on a 1080 x 1920 emulator:

```bash
mkdir -p dapp-store/screenshots
adb -s "$ANDROID_SERIAL" exec-out screencap -p > dapp-store/screenshots/01-room-receipts.png
```

Prepare the public app website, support email, contact email and separate public HTTPS pages for the Terms of Use and Privacy Policy. Open each page while signed out and confirm it returns HTTP 200.

## Submit the first release

1. Sign up in the [Publisher Portal](https://publish.solanamobile.com) and complete the individual or organization profile. Complete KYC or KYB and wait for approval.
2. Connect the dedicated publisher wallet. Keep access to it for subsequent releases.
3. Add the dApp. Use the package from the APK and the listing fields above. Enter the website, email addresses and policy URLs. Upload the icon, banner and four previews. Save and approve the transaction to mint the App NFT.
4. Open **Releases > New Version**. Upload the signed APK and enter **What's New** from the config. Submit and approve each wallet request until the release shows **In Review**.

Follow Solana Mobile's [new app guide](https://docs.solanamobile.com/dapp-store/submit-new-app) and [publisher policy](https://docs.solanamobile.com/dapp-store/publisher-policy) for account and review details.

## Publish a version after creating the app

With the App NFT minted, the [publishing CLI](https://docs.solanamobile.com/dapp-store/publishing-cli) matches the APK package to the existing portal listing. Use the portal for listing fields and media. To inspect the local CLI options:

```bash
npm exec --yes --package=@solana-mobile/dapp-store-cli@1.0.1 -- dapp-store --help
```

Generate a portal API key from **Settings > API Keys** and provide it as `DAPP_STORE_API_KEY` through your secret store. Set `DAPP_STORE_SIGNER` to the path to the publisher wallet's Solana CLI keypair outside the repository. From the repository root with `APK` set as above, publish the version with:

```bash
npm exec --yes --package=@solana-mobile/dapp-store-cli@1.0.1 -- dapp-store \
  --apk-file "$APK" \
  --keypair "${DAPP_STORE_SIGNER:?Set the publisher keypair path}" \
  --whats-new "$(node -p 'require("./dapp-store/listing.json").whatsNew')"
```

Read the release back in the portal and confirm its package, version and **In Review** status.
