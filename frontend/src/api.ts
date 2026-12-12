import type { ApiNetwork, AssetId, AuthorizationAccess, AuthorizationProgress, AuthorizationRequest, Confirmation, DepositView, FundingBody, HistoryEntry, Operation, ParticipantDeposits, Preparation, SubmissionBody, Transition, TransitionBody, WalletBalance } from "../../off-chain/src/api/contracts.js";
export type { ApiNetwork, AssetId, AuthorizationAccess, AuthorizationProgress, Confirmation, DepositView, FundingBody, HistoryEntry, Operation, ParticipantDeposits, Preparation, Transition, WalletBalance };
export type Readiness = { status: "ready"; network: ApiNetwork; asset: AssetId; slot: number; blockHeight: number };
export type Role = "renter" | "provider";
export type Identity = { name: string; address: string; keyHash: string };

export class RequestError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export async function request<T>(base: string, path: string, payload?: unknown): Promise<T> {
  try {
    const response = await fetch(`${base.replace(/\/$/, "")}${path}`, {
      signal: AbortSignal.timeout(30_000),
      ...(payload !== undefined ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new RequestError(data.error?.code ?? "HTTP_ERROR", data.error?.message ?? `Request failed (${response.status}).`);
    return data as T;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError("CONNECTION_ERROR", "Couldn't reach the service. Check the connection and try again.");
  }
}

export function createClient(base = import.meta.env.VITE_GAUCHOBOND_API_URL || "/api") {
  const get = <T>(path: string) => request<T>(base, path);
  const post = <T>(path: string, payload: unknown) => request<T>(base, path, payload);
  const txPath = (hash: string) => `/v1/transactions/${encodeURIComponent(hash)}`;
  const depositPath = (id: string) => `/v1/deposits/${encodeURIComponent(id)}`;
  return {
    ready: () => get<Readiness>("/ready"),
    fund: (body: FundingBody) => post<Preparation>("/v1/deposits/prepare", body),
    deposit: (id: string) => get<DepositView>(depositPath(id)),
    prepare: (id: string, action: Transition, body: TransitionBody) => post<Preparation>(`${depositPath(id)}/${action}/prepare`, body),
    preparation: (hash: string) => get<Preparation>(`${txPath(hash)}/preparation`),
    authorization: (hash: string, access: AuthorizationRequest) => post<AuthorizationProgress>(`${txPath(hash)}/authorization`, access),
    balance: (address: string) => get<WalletBalance>(`/v1/wallets/${encodeURIComponent(address)}/balance`),
    participantDeposits: (address: string, page = 1) => get<ParticipantDeposits>(`/v1/wallets/${encodeURIComponent(address)}/deposits?page=${page}`),
    confirmation: (hash: string) => get<Confirmation>(txPath(hash)),
    submit: (body: SubmissionBody) => post<{ hash: string; status: "submitted" | "confirmed"; duplicate: boolean }>("/v1/transactions/submit", body),
  };
}
export type Client = ReturnType<typeof createClient>;

export interface DemoAdapter {
  participants(): Promise<Record<Role, Identity>>;
  fund(quantity: string): Promise<Preparation>;
  prepare(role: Role, id: string, action: Transition, currentRef: string): Promise<Preparation>;
  sign(role: Role, bodyHash: string, authorization?: AuthorizationAccess): Promise<string>;
}
