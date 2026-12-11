import { AccessibilityInfo, Modal } from "react-native";
import { ReduceMotion, ReducedMotionConfig } from "react-native-reanimated";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { PinSheet } from "@/protection/PinPad";
import { activate, byRole } from "../../../../test/accessibility";
import { MotionPreferences } from "../MotionPreferences";

it("updates an open PIN sheet and its animations when the system preference changes", async () => {
  const initial = Promise.withResolvers<boolean>();
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockReturnValue(initial.promise);
  const remove = jest.fn();
  let change!: (enabled: boolean) => void;
  jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation((name, listener) => {
    expect(name).toBe("reduceMotionChanged");
    change = listener as (enabled: boolean) => void;
    return { remove };
  });
  const cancel = jest.fn();
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(<MotionPreferences><PinSheet visible title="Unlock" onCancel={cancel} onSubmit={jest.fn()} /></MotionPreferences>); });
    const screen = tree!.root;
    const sheet = screen.findByType(Modal);
    expect(sheet.props.animationType).toBe("none");
    await act(async () => change(false));
    expect(sheet.props.animationType).toBe("fade");
    expect(screen.findByType(ReducedMotionConfig).props.mode).toBe(ReduceMotion.Never);
    // The async initial read must not undo a newer native event.
    await act(async () => initial.resolve(true));
    expect(sheet.props.animationType).toBe("fade");
    await act(async () => change(true));
    expect(sheet.props.animationType).toBe("none");
    expect(screen.findByType(ReducedMotionConfig).props.mode).toBe(ReduceMotion.Always);
    await activate(sheet, "button", "Digit 4");
    expect(byRole(sheet, "text", "1 of 6 PIN digits entered")).toBeDefined();
    await activate(sheet, "button", "Cancel");
    expect(cancel).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => tree?.unmount());
    jest.restoreAllMocks();
  }
  expect(remove).toHaveBeenCalledTimes(1);
});
