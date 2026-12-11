import { useWindowDimensions } from "react-native";

/** Give each value its own line when compact columns would squeeze enlarged type. */
export function useLargeText() {
  return useWindowDimensions().fontScale >= 1.5;
}
