#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
: "${JAVA_HOME:?Set JAVA_HOME to the JDK}" "${ANDROID_HOME:?Set ANDROID_HOME to the SDK}"
: "${DEVICE_RUN_DIR:?Set DEVICE_RUN_DIR to a private scratch directory}"
mkdir -p "$DEVICE_RUN_DIR"
scratch=$(cd "$DEVICE_RUN_DIR" && pwd)
export EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 CI=1 NODE_ENV=production
export EXPO_PUBLIC_BOND_GATEWAY=http://127.0.0.1:8080/v1
export EXPO_PUBLIC_SOLANA_DEVNET_RPC=http://127.0.0.1:8080/device-rpc
export ANDROID_USER_HOME="$scratch/android-user" GRADLE_USER_HOME="$scratch/gradle"
export npm_config_cache="$scratch/npm" HOME="$scratch/home"
mkdir -p "$ANDROID_USER_HOME" "$GRADLE_USER_HOME" "$HOME"

cd "$root/app"
if [[ ! -x android/gradlew ]]; then
  npx --no-install expo prebuild -p android --no-install
fi
cd android
# A self-contained emulator APK with an ephemeral certificate. Keep the store
# build's network policy intact. adb reverse carries the device session over USB.
mkdir -p app/src/release/res/xml
for file in app/src/release/AndroidManifest.xml app/src/release/res/xml/device_test_loopback.xml; do
  if [[ -e $file ]]; then echo "Existing release overlay: $file" >&2; exit 1; fi
done
signing=$(mktemp -d "$scratch/signing.XXXXXX")
trap 'rm -f app/src/release/AndroidManifest.xml app/src/release/res/xml/device_test_loopback.xml "$signing/device-test.jks"; rmdir "$signing"' EXIT
cat >app/src/release/AndroidManifest.xml <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:networkSecurityConfig="@xml/device_test_loopback" />
</manifest>
XML
cat >app/src/release/res/xml/device_test_loopback.xml <<'XML'
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
        <domain includeSubdomains="false">localhost</domain>
    </domain-config>
</network-security-config>
XML
export BOND_KEYSTORE="$signing/device-test.jks" BOND_KEYSTORE_ALIAS=device-test
export BOND_KEYSTORE_PASSWORD
BOND_KEYSTORE_PASSWORD=$(openssl rand -hex 24)
# Each invocation gets a new test key. The APK never uses a publisher's key.
umask 077
"$JAVA_HOME/bin/keytool" -genkeypair -keystore "$BOND_KEYSTORE" -alias "$BOND_KEYSTORE_ALIAS" \
  -storepass:env BOND_KEYSTORE_PASSWORD -keypass:env BOND_KEYSTORE_PASSWORD -keyalg RSA \
  -keysize 2048 -validity 7 -dname 'CN=Device Test' >/dev/null
gradle=${DEVICE_GRADLE:-./gradlew}
"$gradle" --no-daemon --max-workers=4 -Dorg.gradle.java.home="$JAVA_HOME" \
  -Dorg.gradle.jvmargs="-Xmx3072m -XX:MaxMetaspaceSize=1g -XX:ActiveProcessorCount=4 -Duser.home=$HOME" \
  -Pkotlin.compiler.execution.strategy=in-process -PreactNativeArchitectures=x86_64 \
  -Pandroid.enableMinifyInReleaseBuilds=false :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease
cp app/build/outputs/apk/release/app-release.apk "$scratch/bond-markets.apk"
sha256sum "$scratch/bond-markets.apk"
