import { isIP } from "node:net";
import { ApiError, type ApiNetwork, type AssetId } from "./contracts.js";

export type ApiConfig = { host: string; port: number; network: ApiNetwork; indexerUrl: URL; asset: AssetId; database: string };

function invalid(variable: string): never {
  throw new ApiError(500, "INVALID_CONFIG", `Check ${variable} in the API environment.`);
}

export function readApiConfig(env: NodeJS.ProcessEnv): ApiConfig {
  const host = env.GAUCHOBOND_API_HOST ?? "127.0.0.1";
  if (isIP(host) === 0 && host !== "localhost") invalid("GAUCHOBOND_API_HOST");
  const port = Number(env.GAUCHOBOND_API_PORT ?? "3000");
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) invalid("GAUCHOBOND_API_PORT");
  const network = env.GAUCHOBOND_NETWORK ?? "local";
  if (network !== "local" && network !== "preprod") invalid("GAUCHOBOND_NETWORK");
  const policyId = env.GAUCHOBOND_ASSET_POLICY ?? "";
  const assetName = env.GAUCHOBOND_ASSET_NAME;
  if (!/^[0-9a-f]{56}$/.test(policyId)) invalid("GAUCHOBOND_ASSET_POLICY");
  if (assetName === undefined || !/^(?:[0-9a-f]{2}){0,32}$/.test(assetName)) invalid("GAUCHOBOND_ASSET_NAME");
  const indexer = env.INDEXER_URL;
  if (!indexer) invalid("INDEXER_URL");
  let indexerUrl: URL;
  try { indexerUrl = new URL(indexer); }
  catch { invalid("INDEXER_URL"); }
  if (!/^https?:$/.test(indexerUrl.protocol) || indexerUrl.username || indexerUrl.password || indexerUrl.search || indexerUrl.hash) invalid("INDEXER_URL");
  if (!indexerUrl.pathname.endsWith("/")) indexerUrl.pathname += "/";
  return { host, port, network, indexerUrl, asset: { policyId, assetName }, database: env.GAUCHOBOND_API_DB ?? "gauchobond-api.sqlite" };
}
