import type { ApiNetwork, AssetId, AuthorizationAccess, AuthorizationProgress, AuthorizationRequest, Confirmation, DepositView, FundingBody, HistoryEntry, Operation, ParticipantDeposits, Preparation as WirePreparation, SubmissionBody, Transition, TransitionBody, WalletBalance } from "../../off-chain/src/api/contracts.js";
export type { ApiNetwork, AssetId, AuthorizationAccess, Confirmation, DepositView, FundingBody, HistoryEntry, Operation, ParticipantDeposits, Transition, WalletBalance };
export type Preparation = WirePreparation & { deadline: number | null };
export type Readiness = { status: "ready"; network: ApiNetwork; asset: AssetId; slot: number; blockHeight: number };
export type Role = "renter" | "provider";
export type Identity = { name: string; address: string; keyHash: string };

export class RequestError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

async function exchange<T>(base: string, path: string, payload?: unknown) {
  const started = performance.now();
  try {
    const response = await fetch(`${base.replace(/\/$/, "")}${path}`, {
      signal: AbortSignal.timeout(30_000),
      ...(payload !== undefined ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new RequestError(data.error?.code ?? "HTTP_ERROR", data.error?.message ?? `Request failed (${response.status}).`);
    return { data: data as T, started, serverTime: response.headers.get("X-GauchoBond-Server-Time") };
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError("CONNECTION_ERROR", "Couldn't reach the service. Check the connection and try again.");
  }
}

export async function request<T>(base: string, path: string, payload?: unknown): Promise<T> {
  return (await exchange<T>(base, path, payload)).data;
}

function timed(draft: WirePreparation, { serverTime, started }: { serverTime: string | null; started: number }): Preparation {
  const server = Number(serverTime);
  const expires = Date.parse(draft.expiresAt);
  // Anchor to the request start, conservatively counting transit time against the remaining budget.
  const deadline = serverTime && /^[0-9]+$/.test(serverTime) && Number.isSafeInteger(server) && server > 0 && Number.isFinite(expires)
    ? started + Math.max(0, expires - server) : null;
  return { ...draft, deadline };
}

export async function requestPreparation(base: string, path: string, payload?: unknown) {
  const response = await exchange<WirePreparation>(base, path, payload);
  return timed(response.data, response);
}

export function createClient(base = import.meta.env.VITE_GAUCHOBOND_API_URL || "/api") {
  const get = <T>(path: string) => request<T>(base, path);
  const post = <T>(path: string, payload: unknown) => request<T>(base, path, payload);
  const txPath = (hash: string) => `/v1/transactions/${encodeURIComponent(hash)}`;
  const depositPath = (id: string) => `/v1/deposits/${encodeURIComponent(id)}`;
  return {
    ready: () => get<Readiness>("/ready"),
    fund: (body: FundingBody) => requestPreparation(base, "/v1/deposits/prepare", body),
    deposit: (id: string) => get<DepositView>(depositPath(id)),
    prepare: (id: string, action: Transition, body: TransitionBody) => requestPreparation(base, `${depositPath(id)}/${action}/prepare`, body),
    preparation: (hash: string) => requestPreparation(base, `${txPath(hash)}/preparation`),
    authorization: async (hash: string, access: AuthorizationRequest) => {
      const response = await exchange<AuthorizationProgress>(base, `${txPath(hash)}/authorization`, access);
      return { ...response.data, preparation: timed(response.data.preparation, response) };
    },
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
