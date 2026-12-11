import type { RefetchOptions } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { Pressable, RefreshControl, SectionList, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";
import { MarketClientError } from "./client";
import { MarketTokenSkeleton, type MarketRowToken } from "./MarketTokenRow";
import { PoweredByCoingecko } from "./PoweredByCoingecko";
import { MarketAsOf } from "./MarketAsOf";

export interface MarketTokenSection {
  key: string;
  label: string;
  heading?: ReactNode;
  items: { key: string; token: MarketRowToken; cachedAsOf?: string }[];
  timeLabel?: string;
  reservePriceTime?: boolean;
  empty: string;
  pending?: boolean;
  skeletonCount?: number;
  paused?: boolean;
  error?: Error | null;
  cached?: boolean;
  stale?: boolean;
  asOf?: string;
  refetch?: (options?: RefetchOptions) => Promise<unknown>;
}

export type MarketSection = MarketTokenSection | { key: string; heading: ReactNode; content: ReactElement };

function toListSection({ items, pending, skeletonCount = 3, paused, error, ...section }: MarketTokenSection) {
  const offline = paused || (error instanceof MarketClientError && (error.code === "network" || error.code === "offline"));
  const loading = pending && !offline && !error;
  const data: { key: string; token?: MarketRowToken; cachedAsOf?: string }[] = loading
    ? Array.from({ length: skeletonCount }, (_, index) => ({ key: `skeleton-${index}` }))
    : items;
  return { ...section, data, loading, offline, error };
}

function SectionStatus({ section }: { section: ReturnType<typeof toListSection> }) {
  const { c, space, radius } = useTokens();
  const { offline, error, cached, stale, refetch } = section;
  const failed = offline || !!error;
  const needsRefresh = failed || stale;

  if (section.loading || (!needsRefresh && section.data.length > 0)) return null;

  return (
    <View style={{ gap: space[2], padding: space[3], borderRadius: radius.md, backgroundColor: c.surfaceAlt }}>
      {failed ? (
        <>
          <Txt variant="callout" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {offline ? "Market connection unavailable" : "Could not load market data"}
          </Txt>
          <Txt variant="caption" muted>
            {error?.message ?? "Check your connection then try again."}
          </Txt>
        </>
      ) : null}
      {!failed && section.data.length === 0 ? <Txt variant="caption" muted>{section.empty}</Txt> : null}
      {needsRefresh && cached ? <Txt variant="caption" color={c.warning}>Showing the last available quotes.</Txt> : null}
      {needsRefresh && refetch ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Retry ${section.label}`}
          onPress={() => void refetch({ cancelRefetch: false })}
          style={{ alignSelf: "flex-start", justifyContent: "center", minHeight: 44, paddingHorizontal: space[3], borderRadius: radius.md, backgroundColor: c.surface }}
        >
          <Txt variant="callout" color={c.verified}>Try again</Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

function SectionSource({ section }: { section: ReturnType<typeof toListSection> }) {
  const { asOf, timeLabel, stale, offline, error } = section;
  return (
    <View>
      {asOf ? <MarketAsOf asOf={asOf} label={timeLabel} cached={!!(stale || offline || error)} /> : null}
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
      <SectionSource section={listSection} />
      {listSection.data.map(({ key, token }, index) => token
        ? renderRow(token, key)
        : <MarketTokenSkeleton key={key} announce={index === 0} reservePriceTime={section.reservePriceTime} />)}
    </View>
  );
}

export function MarketTokenList({ sections, header, footer, refreshing, onRefresh, renderToken }: {
  sections: MarketSection[];
  header: ReactElement;
  footer: ReactElement;
  refreshing: boolean;
  onRefresh: () => void;
  renderToken: (token: MarketRowToken, cachedAsOf?: string) => ReactElement;
}) {
  const { c, space } = useTokens();
  return (
    <SectionList
      sections={sections.map((section) => "content" in section ? { ...section, data: [] } : toListSection(section))}
      keyExtractor={(item) => item.key}
      renderItem={({ item, index, section }) => item.token ? renderToken(item.token, item.cachedAsOf)
        : <MarketTokenSkeleton announce={index === 0} reservePriceTime={"reservePriceTime" in section && section.reservePriceTime} />}
      renderSectionHeader={({ section }) => (
        <View style={{ gap: space[3], paddingBottom: section.heading ? space[2] : 0 }}>
          {section.heading}
          {"content" in section ? section.content : <>
            <SectionStatus section={section} />
            <SectionSource section={section} />
          </>}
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
