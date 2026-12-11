import { Dimensions, Modal, StyleSheet, Text, TextInput, View } from "react-native";
import { act, type ReactTestInstance } from "react-test-renderer";

/** Query the native controls rendered by a route, including the intrinsic edit-field role. */
export function byRole(root: ReactTestInstance, role: string, name: string) {
  const matches = root.findAll((node) => {
    if (node.type !== Text && node.type !== TextInput && !(node.type === View && node.props.accessible)) return false;
    const props = node.props;
    const nativeRole = props.accessibilityRole ?? (node.type === TextInput ? "textbox" : "text");
    const visibleText = [props.children].flat().filter((child) => typeof child === "string").join("");
    if (nativeRole !== role || (props.accessibilityLabel ?? visibleText) !== name || props.accessible === false) return false;
    for (let parent: ReactTestInstance | null = node; parent; parent = parent.parent) {
      if (parent.props.accessibilityElementsHidden || parent.props["aria-hidden"] || parent.props.importantForAccessibility === "no-hide-descendants") return false;
      if (parent.type === Modal && parent.props.visible === false) return false;
      if (parent !== node && parent.type === View && parent.props.accessible) return false;
    }
    return true;
  }, { deep: false });
  if (matches.length !== 1) throw new Error(`Expected one ${role} named "${name}", found ${matches.length}`);
  return matches[0];
}

/** RN Pressability dispatches non-pointer clicks from assistive technology on the native view. */
export function activate(root: ReactTestInstance, role: string, name: string) {
  const control = byRole(root, role, name);
  return act(async () => control.props.onClick({ nativeEvent: {}, target: control, currentTarget: control }));
}

export function expectTouchTarget(control: ReactTestInstance) {
  const { width, height, minWidth, minHeight } = StyleSheet.flatten(control.props.style);
  expect(Math.max(width ?? 0, minWidth ?? 0)).toBeGreaterThanOrEqual(44);
  expect(Math.max(height ?? 0, minHeight ?? 0)).toBeGreaterThanOrEqual(44);
}

export function setLargePhoneText() {
  const window = Dimensions.get("window");
  const screen = Dimensions.get("screen");
  Dimensions.set({ window: { ...window, width: 360, fontScale: 2 }, screen: { ...screen, width: 360, fontScale: 2 } });
  return () => Dimensions.set({ window, screen });
}
