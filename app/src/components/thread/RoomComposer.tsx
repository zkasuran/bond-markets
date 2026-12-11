import { useEffect, useState, type ComponentProps } from "react";
import { AlertSheet } from "@/alerts/AlertSheet";
import { CallSheet } from "@/calls/CallSheet";
import { Button } from "@/components/ui/Button";
import { Txt } from "@/components/ui/Text";
import { PoweredByCoingecko } from "@/market/PoweredByCoingecko";
import type { TokenReference } from "@/market/reference";
import { TokenSkeleton } from "@/market/token-detail/TokenDataBlock";
import { useTokenLookup } from "@/market/token-search";
import { Composer } from "./Composer";
import type { ComposerCommand } from "./composer-commands";
import { CommandPanel, TokenCommandReport, WalletPnlCommand } from "./CommandReports";
import { TokenChoices } from "./TokenSuggestions";

type Split = Extract<ComposerCommand, { kind: "split" }>;
type TokenCommand = Extract<ComposerCommand, { token: TokenReference }>;

function ResolveToken({ reference, onResolved, onClose }: {
  reference: TokenReference; onResolved: (address: string) => void; onClose: () => void;
}) {
  const { mint, matches, hint, retry } = useTokenLookup(reference);
  useEffect(() => { if (mint) onResolved(mint); }, [mint, onResolved]);
  return (
    <CommandPanel title="Find token" onClose={onClose}>
      {hint ? <Txt muted accessibilityLiveRegion="polite">{hint}</Txt> : <TokenSkeleton label="Finding token mint" height={48} />}
      {matches.length > 1 ? <>
        <TokenChoices tokens={matches} onPick={(token) => onResolved(token.address)} />
        <PoweredByCoingecko />
      </> : hint ? <Button title="Retry lookup" variant="secondary" onPress={retry} /> : null}
    </CommandPanel>
  );
}

function TokenCommandSheet({ command, roomId, parentId, onClose }: {
  command: TokenCommand; roomId: string; parentId?: string; onClose: () => void;
}) {
  const [mint, setMint] = useState(command.token.kind === "mint" ? command.token.address : null);
  const [busy, setBusy] = useState(false);
  // Freeze the resolved mint for the lifetime of this review, including a wallet prompt.
  if (!mint) return <ResolveToken reference={command.token} onResolved={setMint} onClose={onClose} />;
  const symbol = command.token.kind === "symbol" ? command.token.symbol : undefined;
  if (command.kind === "call") return <CallSheet token={mint} symbol={symbol} roomId={roomId} parentId={parentId}
    initialDirection={command.direction} initialHorizon={command.horizon} busy={busy} setBusy={setBusy} onClose={onClose} />;
  if (command.kind === "alert") return <AlertSheet token={mint} name={symbol} roomId={roomId} close={onClose}
    initialKind={command.side === "above" ? "price_above" : "price_below"} initialThreshold={command.price} />;
  return <TokenCommandReport kind={command.kind} address={mint} roomId={roomId} onClose={onClose} />;
}

export function RoomComposer({ onSplit, ...props }: Omit<ComponentProps<typeof Composer>, "onCommand"> & { roomId: string; onSplit: (draft: Split) => void }) {
  const [command, setCommand] = useState<Exclude<ComposerCommand, Split> | null>(null);
  function open(draft: ComposerCommand) {
    if (draft.kind === "split") onSplit(draft);
    else setCommand(draft);
  }
  const close = () => setCommand(null);
  return (
    <>
      <Composer {...props} onCommand={open} />
      {command?.kind === "pnl" ? <WalletPnlCommand onClose={close} /> : command ? (
        <TokenCommandSheet command={command} roomId={props.roomId} parentId={props.replyingTo?.id} onClose={close} />
      ) : null}
    </>
  );
}
