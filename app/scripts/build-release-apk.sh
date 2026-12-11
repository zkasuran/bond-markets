#!/usr/bin/env bash
set -euo pipefail

: "${BOND_KEYSTORE:?Set BOND_KEYSTORE to the Android release keystore path}"
: "${BOND_KEYSTORE_PASSWORD:?Set BOND_KEYSTORE_PASSWORD for the Android release key}"
if [[ $BOND_KEYSTORE != /* || ! -f $BOND_KEYSTORE || ! -r $BOND_KEYSTORE ]]; then
  echo 'BOND_KEYSTORE must be an absolute path to a readable keystore file.' >&2
  exit 1
fi

npx --no-install expo prebuild -p android --no-install --clean
cd android
./gradlew :app:assembleRelease
