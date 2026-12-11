import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { formatMarketTime } from "./format";

export function MarketAsOf({ asOf, cached = false }: { asOf: string; cached?: boolean }) {
  const { c } = useTokens();
  return <Txt variant="caption" color={cached ? c.warning : c.textMuted}>
    {`${cached ? "Cached as of" : "As of"} ${formatMarketTime(asOf)}`}
  </Txt>;
}
