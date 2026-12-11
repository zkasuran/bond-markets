import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { formatMarketTime } from "./format";

export function MarketAsOf({ asOf, cached = false, label = cached ? "Cached as of" : "As of" }: {
  asOf: string; cached?: boolean; label?: string;
}) {
  const { c } = useTokens();
  return <Txt variant="caption" color={cached ? c.warning : c.textMuted}>
    {`${label} ${formatMarketTime(asOf)}`}
  </Txt>;
}
