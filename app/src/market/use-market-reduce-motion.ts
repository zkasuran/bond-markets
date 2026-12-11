import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

export function useMarketReduceMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let useInitialValue = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      useInitialValue = false;
      setReduced(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (useInitialValue) setReduced(enabled);
    }).catch(() => undefined);
    return () => {
      useInitialValue = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}
