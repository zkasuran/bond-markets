import { createContext, useContext, type PropsWithChildren } from "react";
import { ReduceMotion, ReducedMotionConfig } from "react-native-reanimated";
import { useMarketReduceMotion } from "@/market/use-market-reduce-motion";

// One native listener for the app, including virtualized rows and open sheets.
const Reduced = createContext(true);

export function MotionPreferences({ children }: PropsWithChildren) {
  const reduced = useMarketReduceMotion();
  return (
    <Reduced.Provider value={reduced}>
      <ReducedMotionConfig mode={reduced ? ReduceMotion.Always : ReduceMotion.Never} />
      {children}
    </Reduced.Provider>
  );
}

export function useReduceMotion() {
  return useContext(Reduced);
}
