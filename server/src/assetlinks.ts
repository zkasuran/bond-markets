const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const BOND_MARKETS_PACKAGE = "com.zkasuran.bondmarkets";

/**
 * The Digital Asset Links statement for Bond Markets by default. An explicit package
 * keeps existing deployments able to serve the statement for their own Android app.
 * `certSha256` is one or more comma-separated SHA-256 signing-cert fingerprints in the
 * colon-separated hex form keytool prints. Malformed input yields null, never a
 * statement that would vouch for the wrong key.
 */
export function androidAssetLinks(pkg = BOND_MARKETS_PACKAGE, certSha256?: string): unknown[] | null {
  if (!/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(pkg) || !certSha256) return null;
  const prints = certSha256.split(",").map((p) => p.trim().toUpperCase()).filter(Boolean);
  if (prints.length === 0 || !prints.every((p) => FINGERPRINT.test(p))) return null;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
      target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: prints },
    },
  ];
}
