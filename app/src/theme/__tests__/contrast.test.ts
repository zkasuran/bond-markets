import { colorForDid, inkOnAccent, paletteForScheme } from "../index";

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(ink: string, ground: string) {
  const a = luminance(ink), b = luminance(ground);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

it.each(["light", "dark"] as const)("keeps small text readable on %s surfaces and filled controls", (scheme) => {
  const c = paletteForScheme(scheme);
  for (const surface of [c.bg, c.surface, c.surfaceAlt, c.surfaceSunken]) {
    for (const ink of [c.text, c.textMuted, c.textFaint, c.brand, c.human, c.agent, c.warning, c.verified, c.tampered]) {
      expect(contrast(ink, surface)).toBeGreaterThanOrEqual(4.5);
    }
  }
  for (const [ink, fill] of [[c.brand, c.brandSoft], [c.agent, c.agentSoft], [c.verified, c.verifiedSoft],
    [c.tampered, c.tamperedSoft], [c.onBrand, c.brand], [c.onBrand, c.agent], [c.onBrand, c.tampered]]) {
    expect(contrast(ink, fill)).toBeGreaterThanOrEqual(4.5);
  }
  for (const did of "abcdef") expect(contrast(inkOnAccent(c), colorForDid(did, c))).toBeGreaterThanOrEqual(4.5);
});
