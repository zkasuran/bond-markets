import {
  getWidgetInfo, requestWidgetUpdateById, type WidgetTaskHandlerProps,
} from "react-native-android-widget";
import { loadWidgetData, type WidgetData, type WidgetWatchlist } from "./data";
import { REFRESH_PRICES, renderWatchlistWidget, WATCHLIST_WIDGETS } from "./WatchlistWidget";

export function createWidgetTasks(
  readWatchlist: () => Promise<WidgetWatchlist | null>,
  launcher = { getWidgetInfo, requestWidgetUpdateById },
) {
  let reading: { controller: AbortController; data: Promise<WidgetData> } | undefined;
  let revision = 0;
  let lastPush = Promise.resolve();
  const drawing = new Map<number, symbol>();

  // Launcher instances at both sizes share one list read and one batch of prices.
  function snapshot() {
    if (!reading) {
      const controller = new AbortController();
      const data = loadWidgetData(readWatchlist, controller.signal).finally(() => {
        if (reading?.controller === controller) reading = undefined;
      });
      reading = { controller, data };
    }
    return reading;
  }

  async function widgetTaskHandler({ widgetAction, widgetInfo, clickAction, renderWidget }: WidgetTaskHandlerProps) {
    if (!WATCHLIST_WIDGETS.some((name) => name === widgetInfo.widgetName)) return;
    const id = widgetInfo.widgetId;
    if (widgetAction === "WIDGET_DELETED") {
      drawing.delete(id);
      return;
    }
    if (widgetAction === "WIDGET_CLICK" && clickAction !== REFRESH_PRICES) return;
    const ticket = Symbol();
    drawing.set(id, ticket);
    try {
      if (widgetAction === "WIDGET_ADDED") {
        renderWidget(renderWatchlistWidget({ rows: [], asOf: null, status: "loading" }, widgetInfo));
      }
      const request = snapshot();
      const data = await request.data;
      if (!request.controller.signal.aborted && drawing.get(id) === ticket) {
        renderWidget(renderWatchlistWidget(data, widgetInfo));
      }
    } finally {
      if (drawing.get(id) === ticket) drawing.delete(id);
    }
  }

  function refreshPinned(fromApp?: () => Promise<WidgetData>): Promise<void> {
    const edit = ++revision;
    reading?.controller.abort();
    reading = undefined;
    // An older native draw must finish before the next edit redraws the same instance.
    const push = async () => {
      if (edit !== revision) return;
      const widgets = (await Promise.all(WATCHLIST_WIDGETS.map((name) => launcher.getWidgetInfo(name)))).flat();
      if (edit !== revision || !widgets.length) return;
      const data = await (fromApp ? fromApp() : snapshot().data);
      if (edit !== revision) return;
      await Promise.all(widgets.map(({ widgetName, widgetId }) => launcher.requestWidgetUpdateById({
        widgetName, widgetId, renderWidget: (info) => renderWatchlistWidget(data, info),
      })));
    };
    lastPush = lastPush.then(push, push);
    return lastPush;
  }

  return { widgetTaskHandler, refreshPinned };
}
