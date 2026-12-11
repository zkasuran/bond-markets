import { useState } from "react";
import { Keyboard, Pressable, TextInput, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { stockCardSnapshot, type StockCardPayload } from "@/model/stock-card";
import { useTokens } from "@/theme";
import { normalizeSearchTerm } from "./client";
import type { MarketMeta, MarketStock } from "./contracts";
import type { useMarketStocks } from "./hooks";
import { ShareTokenSheet } from "./ShareTokenSheet";
import { StockCard } from "./StockCard";
import { TokenSkeleton } from "./token-detail/TokenDataBlock";

function matchingStocks(stocks: MarketStock[], input: string) {
  const terms = normalizeSearchTerm(input).toLowerCase().split(" ").filter(Boolean);
  return stocks.flatMap((stock) => {
    const markets = stock.markets.filter((market) => {
      const text = [stock.name, stock.symbol, stock.assetType, market.name, market.symbol, market.address,
        market.dex, market.dexName, market.quoteCoingeckoId, market.coingeckoId].join(" ").toLowerCase();
      return terms.every((term) => text.includes(term));
    });
    return markets.length ? [{ ...stock, markets }] : [];
  });
}

function StockMarkets({ stock, meta, onShare }: {
  stock: MarketStock; meta: MarketMeta; onShare: (quote: StockCardPayload) => void;
}) {
  const { c, space } = useTokens();
  const [expanded, setExpanded] = useState(false);
  const others = stock.markets.length - 1;
  const markets = expanded ? stock.markets : stock.markets.slice(0, 1);
  const toggleLabel = expanded ? `Show fewer ${stock.name} quotes` : `Show ${others} more ${stock.name} ${others === 1 ? "quote" : "quotes"}`;
  return (
    <View style={{ gap: space[2] }}>
      {markets.map((market, index) => (
        <StockCard key={`${market.address}:${market.dex}:${index}`} quote={stockCardSnapshot(stock, market, meta)} onShare={onShare} />
      ))}
      {others > 0 ? (
        <Pressable accessibilityRole="button" accessibilityLabel={toggleLabel} accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}
          style={{ minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: space[2] }}>
          <Txt variant="callout" color={c.brand}>{toggleLabel}</Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

export function StocksOnSolana({ query }: { query: ReturnType<typeof useMarketStocks> }) {
  const { c, font, radius, space } = useTokens();
  const [input, setInput] = useState("");
  const [shared, setShared] = useState<StockCardPayload>();
  const { data, error, isPending, isFetching, refetch } = query;
  const stocks = matchingStocks(data?.stocks ?? [], input);

  function share(quote: StockCardPayload) {
    Keyboard.dismiss();
    setShared(quote);
  }

  return (
    <View style={{ gap: space[3] }}>
      <Txt variant="body" muted>Compare Solana prices with the underlying share or commodity.</Txt>
      <TextInput accessibilityLabel="Search stocks and commodities" placeholder="Search by name, ticker or market"
        autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" maxLength={100}
        value={input} onChangeText={setInput} placeholderTextColor={c.textFaint}
        style={{ minHeight: 48, paddingHorizontal: space[3], backgroundColor: c.surface, borderWidth: 1,
          borderColor: c.borderStrong, borderRadius: radius.lg, color: c.text, fontFamily: font.sans }} />
      {isPending ? <TokenSkeleton label="Loading stock quotes" height={100} /> : null}
      {error ? <Txt variant="caption" color={c.tampered} accessibilityRole="alert">{error.message}</Txt> : null}
      {error || data?.stale ? <Button title="Retry stock quotes" variant="secondary" loading={isFetching} onPress={() => void refetch()} /> : null}
      {data && !stocks.length ? <Txt variant="caption" muted>{input.trim() ? "No matching quotes. Try another name or ticker."
        : "No Solana stock or commodity markets are quoted right now."}</Txt> : null}
      {data ? stocks.map((stock) => (
        <StockMarkets key={stock.id} stock={stock} meta={{ ...data, stale: data.stale || !!error }} onShare={share} />
      )) : null}
      {shared ? <ShareTokenSheet stock={shared} onClose={() => setShared(undefined)} /> : null}
    </View>
  );
}
