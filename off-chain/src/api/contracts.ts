import type { EscrowRef, EscrowState } from "../escrow.js";

export const hashPattern = "^[0-9a-f]{64}$";
export const refPattern = "^[0-9a-f]{64}#(0|[1-9][0-9]{0,9})$";

export type AssetId = { policyId: string; assetName: string };
export type ApiNetwork = "local" | "preprod";
export type Operation = "fund" | "return" | "refund" | "dispute" | "resolve";
export type Transition = Exclude<Operation, "fund">;
export type FundingBody = { renter: string; provider: string; quantity: string; reserveLovelace?: string };
export type TransitionBody = { payer: string; currentRef: string };
export type AuthorizationAccess = { depositId: string; token: string };
export type AuthorizationRequest = AuthorizationAccess & { witnessSet?: string };
export type SubmissionBody = { bodyHash: string; witnessSets?: string[]; authorization?: AuthorizationAccess };
export type WalletBalance = { network: ApiNetwork; address: string; asset: AssetId; quantity: string; lovelace: string; adaOnlyLovelace: string };

export type DepositTermsDto = {
  renter: string;
  provider: string;
  asset: AssetId;
  quantity: string;
  reserveLovelace: string;
};
export type HistoryEntry = { operation: Operation; transactionHash: string; outputRef: string; confirmedAt?: string; feeInputAddress?: string };
export type DepositView = {
  id: string;
  state: EscrowState | "pending" | "settled";
  currentRef: string | null;
  settlementRef: string | null;
  terms: DepositTermsDto | null;
  history: HistoryEntry[];
};
export type ParticipantDeposits = {
  address: string;
  network: ApiNetwork;
  asset: AssetId;
  deposits: DepositView[];
  nextPage: number | null;
};
export type Preparation = {
  operation: Operation;
  network: ApiNetwork;
  depositId: string;
  currentRef: string | null;
  expectedOutputRef: string;
  unsignedCbor: string;
  bodyHash: string;
  terms: DepositTermsDto;
  requiredSigners: { keyHash: string; roles: string[] }[];
  payer: string;
  feeLovelace: string;
  payerInputs: string[];
  collateral: { inputs: string[]; atRiskLovelace: string } | null;
  validity: { invalidBefore: number | null; invalidHereafter: number };
  expiresAt: string;
  authorizationToken?: string;
};
export type AuthorizationProgress = { preparation: Preparation; signedKeys: string[]; phase: "collecting" | "expired" | "submitted" };
export type Confirmation = {
  hash: string;
  status: "unconfirmed" | "submitted" | "confirmed" | "invalid";
  blockHeight: number | null;
  slot: number | null;
};

export function permitsTransition(state: EscrowState, action: Transition) {
  switch (action) {
    case "return": return state === "funded";
    case "refund": return state === "returned";
    case "dispute": return state !== "disputed";
    case "resolve": return state === "disputed";
  }
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export const chainUnavailable = () => new ApiError(503, "PROVIDER_UNAVAILABLE", "The blockchain provider could not verify the request. Retry shortly.");
export const lineageUnavailable = () => new ApiError(409, "LINEAGE_UNAVAILABLE", "The indexer could not establish a unique continuation of the agreed deposit.");

export function formatRef({ txHash, outputIndex }: EscrowRef): string {
  return `${txHash}#${outputIndex}`;
}

export function parseRef(value: string): EscrowRef {
  const outputIndex = Number(value.slice(65));
  if (!new RegExp(refPattern).test(value) || outputIndex > 0xffffffff) {
    throw new ApiError(400, "INVALID_REFERENCE", "Use a transaction hash and output index in hash#index form.");
  }
  return { txHash: value.slice(0, 64), outputIndex };
}
