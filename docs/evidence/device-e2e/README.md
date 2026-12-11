# Android device run

14 of 14 device checks passed on bond-mafia-35 (Android 15, API 35).

The APK used Mobile Wallet Adapter with Solana Mobile Fake Wallet. Market responses replay the recorded Coingecko fixtures through the local Bond server. The call uses a current blockhash from Solana devnet on the devnet signing path. Fake Wallet simulates submission. The notification uses two recorded prices and an expedited Android background job.

| Step | Result | Observation | Device screenshot |
| --- | --- | --- | --- |
| 1. identity | pass | Fresh install shows the device DID and its Solana address. | [PNG](01-identity.png) |
| 2. authorize | pass | Fake Wallet identifies Bond Markets and asks to authorize the account. | [PNG](02-authorize.png) |
| 3. binding prompt | pass | A separate wallet approval requests the device binding message. | [PNG](03-binding-prompt.png) |
| 4. bound | pass | The APK verified the binding signature and shows the linked wallet. | [PNG](04-bound.png) |
| 5. onboarding | pass | Onboarding enrolled a PIN, saved JUP to the watchlist and opened Market chat with Scout. | [PNG](05-onboarding.png) |
| 6. token | pass | The signed room card shows the JUP snapshot, its posted price and the change since posting. | [PNG](06-token.png) |
| 7. safety | pass | The JUP safety check reports caution. The ten largest wallets hold 64.7052% in the recording. | [PNG](07-safety.png) |
| 8. call prompt | pass | The JUP up call for 24h reached Fake Wallet through Mobile Wallet Adapter. | [PNG](08-call-prompt.png) |
| 9. call signed | pass | The bound wallet signed the memo. Devnet confirmed its blockhash was valid at slot 532011703. Fake Wallet simulated submission. The receipt remains pending. | [PNG](09-call-signed.png) |
| 10. alert rule | pass | The room has a JUP price-above rule at USD 0.19151507483 and Android notification permission. | [PNG](10-alert-rule.png) |
| 11. notification | pass | The server crossed the recorded price threshold while the app was backgrounded. Android delivered the app notification. | [PNG](11-notification.png) |
| 12. open alert | pass | Tapping the notification opened JUP in the installed APK. | [PNG](12-open-alert.png) |
| 13. widget | pass | The Pixel home screen shows JUP at $0.19 with a 24h change of -4.67%. | [PNG](13-widget.png) |
| 14. no crash | pass | The app process is alive with no Bond Markets exception in the Android crash buffer. | [PNG](14-no-crash.png) |

APK SHA-256: `3c080c7a4fa889b22700563a2eec72c16768fc8b7aaf69022581b7c2bcc8dd1b`.

[Machine-readable results](results.json) · [Run the test](../../../tools/device-e2e/)
 · [Signed memo evidence](signed-call.json)
