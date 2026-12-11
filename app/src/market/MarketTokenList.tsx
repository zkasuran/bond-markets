import type { RefetchOptions } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { Pressable, RefreshControl, SectionList, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { MarketClientError } from "./client";
import { formatMarketTime } from "./format";
import { MarketTokenSkeleton, type MarketRowToken } from "./MarketTokenRow";
import { PoweredByCoingecko } from "./PoweredByCoingecko";

export interface MarketTokenSection {
  key: string;
  label: string;
  heading?: ReactNode;
  items: { key: string; token: MarketRowToken }[];
  asOf?: string;
  timeLabel?: string;
  reservePriceTime?: boolean;
  empty: string;
  pending?: boolean;
  skeletonCount?: number;
  paused?: boolean;
  error?: Error | null;
  cached?: boolean;
  stale?: boolean;
  refetch?: (options?: RefetchOptions) => Promise<unknown>;
}

function toListSection({ items, pending, skeletonCount = 3, paused, error, ...section }: MarketTokenSection) {
  const offline = paused || (error instanceof MarketClientError && error.code === "network");
  const loading = pending && !offline && !error;
  const data: { key: string; token?: MarketRowToken }[] = loading
    ? Array.from({ length: skeletonCount }, (_, index) => ({ key: `skeleton-${index}` }))
    : items;
  return { ...section, data, loading, offline, error };
}

function SectionStatus({ section }: { section: ReturnType<typeof toListSection> }) {
  const { c, space, radius } = useTokens();
  const { offline, error, cached, stale, refetch } = section;
  const failed = offline || !!error;
  const lastAvailable = cached && (failed || stale);
  const lastQuotes = <Txt variant="caption" color={c.warning}>Showing the last available quotes.</Txt>;

  if (section.loading) return null;
  if (!failed && section.data.length > 0) return lastAvailable ? lastQuotes : null;

  return (
    <View style={{ gap: space[2], padding: space[3], borderRadius: radius.md, backgroundColor: c.surfaceAlt }}>
      {failed ? (
        <>
          <Txt variant="callout" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {offline ? "Market connection unavailable" : "Could not load market data"}
          </Txt>
          <Txt variant="caption" muted>
            {offline ? "Check your connection then try again." : error?.message}
          </Txt>
          {lastAvailable ? lastQuotes : null}
          {refetch ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Retry ${section.label}`}
              onPress={() => void refetch({ cancelRefetch: false })}
              style={{ alignSelf: "flex-start", justifyContent: "center", minHeight: 44, paddingHorizontal: space[3], borderRadius: radius.md, backgroundColor: c.surface }}
            >
              <Txt variant="callout" color={c.verified}>Try again</Txt>
            </Pressable>
          ) : null}
        </>
      ) : <Txt variant="caption" muted>{section.empty}</Txt>}
    </View>
  );
}

function SectionSource({ asOf, timeLabel = "As of" }: Pick<MarketTokenSection, "asOf" | "timeLabel">) {
  return (
    <View>
      {asOf ? <Txt variant="caption" muted>{`${timeLabel} ${formatMarketTime(asOf)}`}</Txt> : null}
      <PoweredByCoingecko />
    </View>
  );
}

/** Render search choices inside the onboarding form's existing scroll view. */
export function InlineMarketTokenList({ section, renderRow }: {
  section: MarketTokenSection;
  renderRow: (token: MarketRowToken, key: string) => ReactNode;
}) {
  const { space } = useTokens();
  const listSection = toListSection(section);
  return (
    <View style={{ gap: space[2] }}>
      <SectionStatus section={listSection} />
      <SectionSource asOf={section.asOf} timeLabel={section.timeLabel} />
      {listSection.data.map(({ key, token }, index) => token
        ? renderRow(token, key)
        : <MarketTokenSkeleton key={key} announce={index === 0} reservePriceTime={section.reservePriceTime} />)}
    </View>
  );
}

export function MarketTokenList({ sections, header, footer, refreshing, onRefresh, renderToken }: {
  sections: MarketTokenSection[];
  header: ReactElement;
  footer: ReactElement;
  refreshing: boolean;
  onRefresh: () => void;
  renderToken: (token: MarketRowToken) => ReactElement;
}) {
  const { c, space } = useTokens();
  return (
    <SectionList
      sections={sections.map(toListSection)}
      keyExtractor={(item) => item.key}
      renderItem={({ item, index, section }) => item.token ? renderToken(item.token)
        : <MarketTokenSkeleton announce={index === 0} reservePriceTime={section.reservePriceTime} />}
      renderSectionHeader={({ section }) => (
        <View style={{ gap: space[3], paddingBottom: section.heading ? space[2] : 0 }}>
          {section.heading}
          <SectionStatus section={section} />
          <SectionSource asOf={section.asOf} timeLabel={section.timeLabel} />
        </View>
      )}
      renderSectionFooter={() => <View style={{ height: space[6] }} />}
      ListHeaderComponent={header}
      ListHeaderComponentStyle={{ paddingBottom: space[3] }}
      ListFooterComponent={footer}
      contentContainerStyle={{ padding: space[4], paddingBottom: space[8] }}
      initialNumToRender={20}
      windowSize={7}
      keyboardShouldPersistTaps="handled"
      stickySectionHeadersEnabled={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.brand} colors={[c.brand]} progressBackgroundColor={c.surface} />}
    />
  );
}
