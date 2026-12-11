import { Tabs } from "expo-router";
import { useTokens } from "@/theme";
import { BondTabBar } from "@/components/BondTabBar";
import { useReduceMotion } from "@/components/motion/MotionPreferences";

export default function TabsLayout() {
  const { c } = useTokens();
  const reduced = useReduceMotion();
  return (
    <Tabs
      tabBar={(props) => <BondTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: c.bg },
        animation: reduced ? "none" : "shift",
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Rooms" }} />
      <Tabs.Screen name="markets" options={{ title: "Market" }} />
      <Tabs.Screen name="agents" options={{ title: "Agents" }} />
      <Tabs.Screen name="you" options={{ title: "You" }} />
    </Tabs>
  );
}
