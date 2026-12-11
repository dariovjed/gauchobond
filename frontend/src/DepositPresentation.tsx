import { Check, Clipboard, Clock3, ExternalLink } from "lucide-react";
import type { ApiNetwork, Confirmation, DepositView, HistoryEntry, Identity, Preparation } from "./api";
import { activities, formatAmount, roles } from "./model";

export function ReferenceValue({ label, value, copy }: { label: string; value: string; copy: (value: string) => void }) {
  return <span className="reference-value"><code>{value}</code><button type="button" className="icon-button" aria-label={`Copy ${label}`} onClick={() => copy(value)}><Clipboard size={16} /></button></span>;
}

export function nextDepositAction(deposit: DepositView, identity?: Identity) {
  if (deposit.state === "pending") return "Waiting for funding confirmation on chain.";
  if (deposit.state === "settled") return undefined;
  if (!identity || !deposit.terms || ![deposit.terms.renter, deposit.terms.provider].includes(identity.address)) {
    return "Connect the renter or rental provider wallet to take action.";
  }
  if (deposit.state === "funded") return identity.address === deposit.terms.provider
    ? "Confirm the vehicle return to start the refund." : "Awaiting rental provider confirmation. You can open a dispute if needed.";
  if (deposit.state === "returned") return "Prepare or resume the refund. Both participants must approve the same transaction.";
  return "Prepare or resume a resolution when both participants agree.";
}

export function DepositTimeline({ deposit, draft, collected, pending, status }: {
  deposit: DepositView; draft?: Preparation; collected: number; pending: boolean; status?: Confirmation["status"];
}) {
  const operations = new Set(deposit.history.map((item) => item.operation));
  const disputed = operations.has("dispute");
  const settlement = disputed ? "resolve" : "refund";
  const confirmed = operations.has(settlement);
  let authorization = "Upcoming";
  if (confirmed) authorization = "Included in confirmed settlement";
  else if (draft?.operation === settlement && pending && status !== "invalid") authorization = "Submitted · awaiting confirmation";
  else if (draft?.operation === settlement) authorization = `${collected}/${draft.requiredSigners.length} signatures collected · off chain`;
  else if (operations.has(disputed ? "dispute" : "return")) authorization = "Both participants must approve";
  const steps = [
    { label: "Deposit secured", state: operations.has("fund") ? "Confirmed on chain" : "Awaiting confirmation" },
    { label: disputed ? "Dispute opened" : "Vehicle returned", state: operations.has(disputed ? "dispute" : "return") ? "Confirmed on chain" : "Upcoming" },
    { label: disputed ? "Mutual authorization" : "Refund authorization", state: authorization },
    { label: disputed ? "Dispute resolved" : "Refund completed", state: confirmed ? "Confirmed on chain" : "Upcoming" },
  ];
  return <section className="lifecycle" aria-label="Deposit lifecycle"><h2>Deposit lifecycle</h2><ol>{steps.map(({ label, state }) => <li key={label} data-confirmed={state === "Confirmed on chain"}>
    {state === "Confirmed on chain" ? <Check size={16} aria-hidden="true" /> : <Clock3 size={16} aria-hidden="true" />}<strong>{label}</strong><small>{state}</small>
  </li>)}</ol></section>;
}

export function HistoryDetails({ entry, deposit, network, decimals, symbol, copy, openDeposit }: {
  entry: HistoryEntry; deposit: DepositView; network?: ApiNetwork; decimals: number; symbol: string; copy: (value: string) => void; openDeposit?: () => void;
}) {
  const terms = deposit.terms;
  const feeRole = entry.feeInputAddress && (entry.feeInputAddress === terms?.renter ? "renter" : entry.feeInputAddress === terms?.provider ? "provider" : undefined);
  return <li><div className="history-heading">{openDeposit ? <button className="text-button" onClick={openDeposit}>{activities[entry.operation]}</button> : <strong>{activities[entry.operation]}</strong>}<span>Confirmed on chain</span></div>
    <small>{entry.confirmedAt ? <time dateTime={entry.confirmedAt}>{new Date(entry.confirmedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time> : "Confirmation time unavailable"}
      {terms && <> · {formatAmount(terms.quantity, decimals)} {symbol} + {formatAmount(terms.reserveLovelace, 6)} ADA reserve</>}
      {feeRole && <> · Fee inputs from {roles[feeRole]}</>}
    </small>
    <ReferenceValue label={`${activities[entry.operation].toLowerCase()} transaction hash`} value={entry.transactionHash} copy={copy} />
    {network === "preprod" && <a className="explorer-link" href={`https://preprod.cexplorer.io/tx/${entry.transactionHash}`} target="_blank" rel="noreferrer">View on Preprod explorer <ExternalLink size={13} /></a>}
  </li>;
}
