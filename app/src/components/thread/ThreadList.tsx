import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { AppState, FlatList, type FlatListInstance, type FlatListProps } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { useIsFocused } from "expo-router";
import { normalizePriceAddresses } from "@/market/client";
import { useVisibleMarketPrices } from "@/market/hooks";
import { isType } from "@/model/messages";
import type { BondNode } from "@/model/node";
import type { RenderRow } from "@/model/thread";
import { attestedRoomMembers } from "@/seeker/attestation";
import { useSeekerKey } from "@/seeker/use-seeker-key";
import { useBond } from "@/state/store";
import { useTokens } from "@/theme";
import { enter } from "@/theme/motion";
import { MessageNode } from "./MessageNode";

const VIEWABILITY = { itemVisiblePercentThreshold: 1, minimumViewTime: 150 };

export function ThreadList({ rows, nodes, initialIds, streaming, onReply, onToggleCollapse, children }: {
  rows: RenderRow[];
  nodes: readonly BondNode[];
  initialIds: ReadonlySet<string>;
  streaming: Record<string, boolean>;
  onReply: (node: BondNode) => void;
  onToggleCollapse: (id: string) => void;
  children: ReactElement;
}) {
  const { space } = useTokens();
  const list = useRef<FlatListInstance>(null);
  const reducedMotion = useReducedMotion();
  const lastScrolled = useRef<string | undefined>(undefined);
  const [visible, setVisible] = useState<string[]>([]);
  const focused = useIsFocused();
  const [appState, setAppState] = useState(AppState.currentState);
  useEffect(() => {
    const sub = AppState.addEventListener("change", setAppState);
    return () => sub.remove();
  }, []);
  const quotes = useVisibleMarketPrices(focused && (!appState || appState === "active") ? visible : []);
  const self = useBond((s) => s.identity);
  const profiles = useMemo(() => {
    const authors = nodes.map((node) => node.author).filter((author) => author?.seekerAttestation);
    if (self?.seekerAttestation) authors.push(self);
    return authors;
  }, [nodes, self]);
  const issuer = useSeekerKey(profiles.length > 0);
  const seekers = useMemo(() => attestedRoomMembers(profiles, issuer), [profiles, issuer]);
  const onViewable = useCallback<NonNullable<FlatListProps<RenderRow>["onViewableItemsChanged"]>>(({ viewableItems }) => {
    const mints: string[] = [];
    for (const { item, isViewable } of viewableItems) {
      const { node } = item as RenderRow;
      if (isViewable && isType(node, "token_card")) mints.push(node.payload.address);
    }
    const next = normalizePriceAddresses(mints);
    setVisible((prev) => prev.length === next.length && prev.every((mint, i) => mint === next[i]) ? prev : next);
  }, []);

  return (
    <FlatList
      ref={list}
      data={rows}
      keyExtractor={(row) => row.node.id}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingVertical: space[3], flexGrow: 1 }}
      ListEmptyComponent={children}
      onViewableItemsChanged={onViewable}
      viewabilityConfig={VIEWABILITY}
      onContentSizeChange={() => {
        // A quote or chart arriving must not pull someone away from the card they are reading.
        const last = rows.at(-1)?.node.id;
        if (last && (last !== lastScrolled.current || streaming[last])) list.current?.scrollToEnd({ animated: !reducedMotion });
        lastScrolled.current = last;
      }}
      renderItem={({ item: row }) => (
        <Animated.View entering={initialIds.has(row.node.id) ? undefined : enter.message()}>
          <MessageNode row={row} streaming={!!streaming[row.node.id]} onReply={onReply} onToggleCollapse={onToggleCollapse}
            seekerMember={seekers.has(row.node.author?.did)}
            tokenQuote={isType(row.node, "token_card") ? quotes.get(row.node.payload.address) : undefined} />
        </Animated.View>
      )}
    />
  );
}
