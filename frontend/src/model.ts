import type { ApiNetwork, AssetId, Confirmation, DepositView, Identity, Operation, Preparation, Readiness, Role, Transition } from "./api";

export const states: Record<DepositView["state"], string> = { pending: "Pending", funded: "Funded", returned: "Returned", disputed: "Disputed", settled: "Settled" };
export const operations: Record<Operation, string> = { fund: "Fund deposit", return: "Confirm return", refund: "Refund deposit", dispute: "Open dispute", resolve: "Resolve dispute" };
export const activities: Record<Operation, string> = { fund: "Deposit funded", return: "Vehicle return confirmed", refund: "Refund settled", dispute: "Dispute opened", resolve: "Dispute resolved" };
export const roles: Record<Role, string> = { renter: "Renter", provider: "Rental provider" };
export const networkLabels: Record<ApiNetwork, string> = { local: "Local Devnet", preprod: "Cardano Preprod" };
export const short = (value: string) => value.length > 26 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value;
export const hashPattern = /^[0-9a-f]{64}$/;
export const refPattern = /^[0-9a-f]{64}#(?:0|[1-9][0-9]{0,9})$/;

export function assetDisplay(ready: { network: ApiNetwork; asset: AssetId } | undefined) {
  const { VITE_GAUCHOBOND_NETWORK: network, VITE_GAUCHOBOND_ASSET_UNIT: unit, VITE_GAUCHOBOND_ASSET_SYMBOL: symbol, VITE_GAUCHOBOND_ASSET_DECIMALS: decimals } = import.meta.env;
  const places = Number(decimals ?? "0");
  if (ready && network === ready.network && unit === ready.asset.policyId + ready.asset.assetName &&
      symbol && /^[a-zA-Z0-9-]{1,16}$/.test(symbol) && Number.isInteger(places) && places >= 0 && places <= 18) {
    return { symbol: ready.network === "local" ? `Test ${symbol}` : symbol, decimals: places };
  }
  if (ready?.network === "local" && ready.asset.assetName === "4445562d5745422d4d4f434b2d555344") return { symbol: "Test USD", decimals: 6 };
  return ready?.network === "local" ? { symbol: "test units", decimals: 0 } : { symbol: "units", decimals: 0 };
}

export function formatAmount(quantity: string, decimals: number) {
  const scale = 10n ** BigInt(decimals);
  const value = BigInt(quantity);
  const fraction = decimals ? (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return `${(value / scale).toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
}

export function parseAmount(text: string, decimals: number) {
  if (!/^\d+(?:\.\d+)?$/.test(text) || text.length > 60) throw new Error("Enter a positive deposit amount.");
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > decimals) throw new Error(`Enter at most ${decimals} decimal places.`);
  const amount = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (amount <= 0n || amount > (1n << 64n) - 1n) throw new Error("Enter an amount within the supported native asset range.");
  return amount.toString();
}

export function eligibleActions(deposit: DepositView, identity?: Identity): Transition[] {
  if (!identity || !deposit.currentRef || !deposit.terms) return [];
  const renter = deposit.terms.renter === identity.address;
  const provider = deposit.terms.provider === identity.address;
  if (!renter && !provider) return [];
  if (deposit.state === "funded") return provider ? ["return", "dispute"] : ["dispute"];
  if (deposit.state === "returned") return ["refund", "dispute"];
  return deposit.state === "disputed" ? ["resolve"] : [];
}

export function secondsRemaining(draft: Preparation, now: number, tip?: Readiness) {
  const expiry = Date.parse(draft.expiresAt);
  if (!Number.isFinite(expiry) || (tip && tip.slot >= draft.validity.invalidHereafter)) return 0;
  return Math.max(0, Math.ceil((expiry - now) / 1000));
}

export type Witness = { bodyHash: string; keyHash: string; witnessSet: string };
export function validateWitness(draft: Preparation, value: unknown): Witness {
  const witness = value as Partial<Witness> | null;
  if (witness?.bodyHash !== draft.bodyHash || !draft.requiredSigners.some(({ keyHash }) => keyHash === witness?.keyHash) ||
      typeof witness.witnessSet !== "string" || witness.witnessSet.length > 16_384 || !/^(?:[0-9a-f]{2})+$/.test(witness.witnessSet)) {
    throw new Error("Use a witness for a required signer on this exact transaction body.");
  }
  return witness as Witness;
}

export function confirmationText(confirmation: Confirmation) {
  switch (confirmation.status) {
    case "confirmed": return "Confirmed on chain";
    case "invalid": return "Rejected on chain";
    case "submitted": return "Submitted · awaiting confirmation";
    default: return "Awaiting confirmation";
  }
}
