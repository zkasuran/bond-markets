import { memo, useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { FlatList, View, type FlatListInstance, type FlatListProps } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { isType } from "@/model/messages";
import type { BondNode } from "@/model/node";
import type { RenderRow } from "@/model/thread";
import { useTokens } from "@/theme";
import { enter } from "@/theme/motion";
import { MessageNode } from "./MessageNode";
import { ThreadPrices, ThreadQuoteContext } from "./ThreadPrices";
import { createThreadQuoteStore, setVisibleCards } from "./thread-quotes";

const VIEWABILITY = { itemVisiblePercentThreshold: 1, minimumViewTime: 150 };
const KEEP_VISIBLE_POSITION = { minIndexForVisible: 0 };
const MESSAGE_ENTER = enter.message();
const keyExtractor = ({ node }: RenderRow) => node.id;

interface RowActions {
  onReply: (node: BondNode) => void;
  onToggleCollapse: (id: string) => void;
}

const ThreadRow = memo(function ThreadRow({ node, depth, hiddenCount, streaming, animate, onReply, onToggleCollapse }:
  RenderRow & RowActions & { streaming: boolean; animate: boolean }) {
  return (
    <Animated.View entering={animate ? MESSAGE_ENTER : undefined}>
      <MessageNode row={{ node, depth, hiddenCount }} streaming={streaming} onReply={onReply} onToggleCollapse={onToggleCollapse} />
    </Animated.View>
  );
});

export function ThreadList({ rows, initialIds, streaming, onReply, onToggleCollapse, children }: {
  rows: RenderRow[];
  initialIds: ReadonlySet<string>;
  streaming: Record<string, boolean>;
  children: ReactElement;
} & RowActions) {
  const { space } = useTokens();
  const list = useRef<FlatListInstance>(null);
  const reducedMotion = useReducedMotion();
  const [store] = useState(createThreadQuoteStore);
  // Start at the newest message without estimating the height of unmeasured rows.
  const newestFirst = useMemo(() => [...rows].reverse(), [rows]);
  const latest = newestFirst[0]?.node.id;
  const lastScrolled = useRef(latest);
  const contentStyle = useMemo(() => ({ paddingVertical: space[3], flexGrow: 1, justifyContent: "flex-end" as const }), [space]);

  const onViewable = useCallback<NonNullable<FlatListProps<RenderRow>["onViewableItemsChanged"]>>(({ viewableItems }) => {
    const visible = new Map<string, string>();
    for (const { item, isViewable } of viewableItems) {
      if (!isViewable) continue;
      const { node } = item as RenderRow;
      if (isType(node, "token_card")) visible.set(node.id, node.payload.address);
    }
    setVisibleCards(store, visible);
  }, [store]);
  const onContentSizeChange = useCallback(() => {
    if (latest && latest !== lastScrolled.current) list.current?.scrollToOffset({ offset: 0, animated: !reducedMotion });
    lastScrolled.current = latest;
  }, [latest, reducedMotion]);
  const renderItem = useCallback<NonNullable<FlatListProps<RenderRow>["renderItem"]>>(({ item }) => (
    <ThreadRow {...item} streaming={!!streaming[item.node.id]} animate={!initialIds.has(item.node.id)}
      onReply={onReply} onToggleCollapse={onToggleCollapse} />
  ), [streaming, initialIds, onReply, onToggleCollapse]);

  return (
    <ThreadQuoteContext.Provider value={store}>
      <ThreadPrices store={store} />
      <FlatList
        ref={list}
        data={newestFirst}
        inverted
        windowSize={9}
        maintainVisibleContentPosition={KEEP_VISIBLE_POSITION}
        keyExtractor={keyExtractor}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={contentStyle}
        ListEmptyComponent={latest === undefined ? <View style={{ flex: 1 }}>{children}</View> : undefined}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={VIEWABILITY}
        onContentSizeChange={onContentSizeChange}
        renderItem={renderItem}
      />
    </ThreadQuoteContext.Provider>
  );
}
