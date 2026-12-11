import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { Txt } from "@/components/ui/Text";
import { useTokens } from "@/theme";

/** A handled failure can return a more specific message than the action's fallback. */
export type StepAction = (action: () => Promise<string | void>, fallback: string) => Promise<void>;

export interface StepActionProps {
  busy: boolean;
  error?: string;
  run: StepAction;
}

export function StepPanel({ title, intro, header, children, actions, error }: {
  title: string;
  intro: string;
  header?: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  error?: string;
}) {
  const { c, space } = useTokens();
  return (
    <>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={{ flexGrow: 1, gap: space[5], paddingTop: space[4], paddingBottom: space[4] }}>
        {header}
        <View style={{ gap: space[2] }}>
          <Txt variant="display" accessibilityRole="header">{title}</Txt>
          <Txt variant="body" muted>{intro}</Txt>
        </View>
        {children}
      </ScrollView>
      <View style={{ paddingVertical: space[3], gap: space[2] }}>
        {error ? <Txt variant="caption" accessibilityRole="alert" color={c.tampered}>{error}</Txt> : null}
        {actions}
      </View>
    </>
  );
}
