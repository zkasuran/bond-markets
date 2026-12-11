import type { WidgetInfo, WidgetRepresentation, WidgetTaskHandlerProps } from "react-native-android-widget";
import { buildWidgetTree, type WidgetTree } from "react-native-android-widget/src/api/build-widget-tree";
import contract from "../../../../server/test/contracts/market-prices.json";
import { MARKET_ATTRIBUTION, readMarketPrices } from "../../market/contracts";
import { createWidgetTasks } from "../tasks";

jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));

const quotes = readMarketPrices(contract);
const [bonk, jup] = quotes.prices;
const tokens = [{ address: jup.address, symbol: "JUP" }, { address: bonk.address, symbol: "BONK" }];
const compact: WidgetInfo = {
  widgetId: 4, widgetName: "BondWatchlist", width: 130, height: 128,
  screenInfo: { screenWidthDp: 360, screenHeightDp: 720, density: 2, densityDpi: 320, fontScale: 1 },
};
const wide = { ...compact, widgetId: 5, widgetName: "BondWatchlistWide", width: 280 };

function event(widgetAction: WidgetTaskHandlerProps["widgetAction"], widgetInfo = compact, clickAction?: string) {
  return { widgetAction, widgetInfo, clickAction, renderWidget: jest.fn<void, [WidgetRepresentation]>() };
}

// Exercise the same JSX-to-native conversion the headless worker runs outside React.
function propsOf(tree: WidgetTree): Record<string, unknown>[] {
  return [tree.props as Record<string, unknown>, ...(tree.children ?? []).flatMap(propsOf)];
}

function themes(frame: WidgetRepresentation) {
  if (!("light" in frame) || !frame.dark) throw new Error("Both widget themes are required");
  return [frame.light, frame.dark].map((view) => propsOf(buildWidgetTree(view)));
}

it("shares a batch across added, updated or resized widgets and builds working native actions in both themes", async () => {
  const prices = jest.fn(async () => quotes);
  const { widgetTaskHandler } = createWidgetTasks(async () => ({ tokens, prices }));
  const events = [event("WIDGET_ADDED"), event("WIDGET_RESIZED", wide)];
  await Promise.all(events.map(widgetTaskHandler));
  expect(prices).toHaveBeenCalledTimes(1);
  expect(themes(events[0].renderWidget.mock.calls[0][0])[0]).toContainEqual(expect.objectContaining({ text: "Updating prices" }));
  for (const e of events) {
    const frames = themes(e.renderWidget.mock.lastCall![0]);
    expect(frames[0][0].backgroundColor).not.toBe(frames[1][0].backgroundColor);
    for (const view of frames) {
      const text = view.map((p) => p.text).filter(Boolean);
      expect(text).toEqual(expect.arrayContaining(["JUP", "BONK", "-4.67%", "As of 2026-12-11 12:30Z",
        e.widgetInfo === compact ? "$0.0₅1867" : "$0.000001867"]));
      expect(view.filter((p) => p.clickAction === "OPEN_URI").map((p) => p.clickActionData)).toEqual([
        { uri: "bondmarkets://markets" }, { uri: `bondmarkets://token/${jup.address}` },
        { uri: `bondmarkets://token/${bonk.address}` }, { uri: MARKET_ATTRIBUTION.url },
      ]);
      expect(view.filter((p) => p.text === MARKET_ATTRIBUTION.text)).toEqual([
        expect.objectContaining({ clickAction: "OPEN_URI", clickActionData: { uri: MARKET_ATTRIBUTION.url } }),
      ]);
    }
  }
  await widgetTaskHandler(event("WIDGET_UPDATE"));
  await widgetTaskHandler(event("WIDGET_CLICK", compact, "REFRESH_PRICES"));
  expect(prices).toHaveBeenCalledTimes(3);
});

it("ignores unrelated widgets and clicks and never paints a deleted instance", async () => {
  const read = Promise.withResolvers<typeof quotes>();
  const source = jest.fn(async () => ({ tokens, prices: () => read.promise }));
  const { widgetTaskHandler } = createWidgetTasks(source);
  await widgetTaskHandler(event("WIDGET_CLICK", compact, "OPEN_URI"));
  await widgetTaskHandler(event("WIDGET_ADDED", { ...compact, widgetName: "Other" }));
  expect(source).not.toHaveBeenCalled();
  const update = event("WIDGET_UPDATE");
  const pending = widgetTaskHandler(update);
  await widgetTaskHandler(event("WIDGET_DELETED"));
  read.resolve(quotes);
  await pending;
  expect(update.renderWidget).not.toHaveBeenCalled();
});

it("redraws each pinned size after an app edit and discards a slower pre-edit result", async () => {
  const started = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<typeof quotes>();
  const frames: WidgetRepresentation[] = [];
  const widgets = [compact, wide];
  const oneLeft = [tokens[1]];
  const source = jest.fn(async () => ({ tokens: oneLeft, prices: async () => quotes }))
    .mockResolvedValueOnce({ tokens, prices: () => { started.resolve(); return slow.promise; } });
  const { widgetTaskHandler, refreshPinned } = createWidgetTasks(source, {
    getWidgetInfo: async (name) => widgets.filter((w) => w.widgetName === name),
    requestWidgetUpdateById: async ({ renderWidget, widgetId }) => {
      frames.push(await renderWidget(widgets.find((w) => w.widgetId === widgetId)!));
    },
  });
  const beforeEdit = event("WIDGET_UPDATE");
  const pending = widgetTaskHandler(beforeEdit);
  await started.promise;
  await refreshPinned();
  slow.resolve(quotes);
  await pending;
  expect(beforeEdit.renderWidget).not.toHaveBeenCalled();
  expect(frames).toHaveLength(2);
  for (const frame of frames) {
    const [view] = themes(frame);
    expect(view.some((p) => p.text === "BONK")).toBe(true);
    expect(view.some((p) => p.text === "JUP")).toBe(false);
  }
  widgets.length = 0;
  await refreshPinned();
  expect(source).toHaveBeenCalledTimes(2);
});
