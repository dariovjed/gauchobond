import { isIP } from "node:net";
import { ApiError, type ApiNetwork, type AssetId } from "./contracts.js";
import { isKoiosPreprod, KOIOS_PREPROD } from "./koios.js";

type ProviderSelection = { network: "local"; provider: "yaci"; indexerUrl: URL } | { network: "preprod"; provider: "koios"; indexerUrl: URL; token?: string };
export type ApiConfig = ProviderSelection & { host: string; port: number; asset: AssetId; database: string };

function invalid(variable: string): never {
  throw new ApiError(500, "INVALID_CONFIG", `Check ${variable} in the API environment.`);
}

export function readProviderConfig(env: NodeJS.ProcessEnv): ProviderSelection {
  const network = env.GAUCHOBOND_NETWORK ?? "local";
  if (network !== "local" && network !== "preprod") invalid("GAUCHOBOND_NETWORK");
  const provider = env.GAUCHOBOND_PROVIDER ?? (network === "preprod" ? "koios" : "yaci");
  if (provider !== (network === "preprod" ? "koios" : "yaci")) invalid("GAUCHOBOND_PROVIDER");
  const indexer = env.INDEXER_URL ?? (network === "preprod" ? KOIOS_PREPROD : undefined);
  if (!indexer) invalid("INDEXER_URL");
  let indexerUrl: URL;
  try { indexerUrl = new URL(indexer); }
  catch { invalid("INDEXER_URL"); }
  if (!/^https?:$/.test(indexerUrl.protocol) || indexerUrl.username || indexerUrl.password || indexerUrl.search || indexerUrl.hash) invalid("INDEXER_URL");
  if (!indexerUrl.pathname.endsWith("/")) indexerUrl.pathname += "/";
  if (network === "preprod") {
    if (!isKoiosPreprod(indexerUrl) || env.GAUCHOBOND_LOCAL_DEMO === "1") invalid("Preprod provider and demo settings");
    const token = env.KOIOS_API_TOKEN?.trim() || undefined;
    if (token && /[^A-Za-z0-9._~-]/.test(token)) invalid("KOIOS_API_TOKEN");
    return { network, provider: "koios", indexerUrl, token };
  }
  return { network, provider: "yaci", indexerUrl };
}

export function readApiConfig(env: NodeJS.ProcessEnv): ApiConfig {
  const host = env.GAUCHOBOND_API_HOST ?? "127.0.0.1";
  if (isIP(host) === 0 && host !== "localhost") invalid("GAUCHOBOND_API_HOST");
  const port = Number(env.GAUCHOBOND_API_PORT ?? "3000");
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) invalid("GAUCHOBOND_API_PORT");
  const policyId = env.GAUCHOBOND_ASSET_POLICY ?? "";
  const assetName = env.GAUCHOBOND_ASSET_NAME;
  if (!/^[0-9a-f]{56}$/.test(policyId)) invalid("GAUCHOBOND_ASSET_POLICY");
  if (assetName === undefined || !/^(?:[0-9a-f]{2}){0,32}$/.test(assetName)) invalid("GAUCHOBOND_ASSET_NAME");
  return { ...readProviderConfig(env), host, port, asset: { policyId, assetName }, database: env.GAUCHOBOND_API_DB ?? "gauchobond-api.sqlite" };
}
