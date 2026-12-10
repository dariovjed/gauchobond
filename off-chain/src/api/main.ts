import { YaciApiChain } from "./chain.js";
import { readApiConfig } from "./config.js";
import { ApiError } from "./contracts.js";
import { FundingReferences } from "./deposits.js";
import { createApi } from "./http.js";
import { EscrowService } from "./service.js";
import { KoiosApiChain } from "./koios.js";

async function start() {
  const config = readApiConfig(process.env);
  const { chain, input, identity } = await (async () => {
    if (config.provider === "koios") {
      const chain = new KoiosApiChain(config.indexerUrl, config.token);
      return { chain, ...await chain.identifyNetwork(config.network) };
    }
    const chain = new YaciApiChain(config.indexerUrl);
    return { chain, ...await chain.identifyNetwork(config.network) };
  })();
  const origins = new FundingReferences(config.database, `${identity}:${config.asset.policyId}${config.asset.assetName}`);
  const service = new EscrowService(chain, origins, input, config.network, config.asset);
  const api = createApi(service, true);
  try { await api.listen({ host: config.host, port: config.port }); }
  catch (error) {
    await api.close();
    throw error;
  }

  const shutdown = async () => {
    await api.close();
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void shutdown().catch(() => {
      api.log.error({ code: "SHUTDOWN_FAILED" }, "API shutdown failed");
      process.exitCode = 1;
    }));
  }
}

void start().catch((error: unknown) => {
  const failure = error instanceof ApiError ? { code: error.code, message: error.message } : { code: "STARTUP_FAILED", message: "Check the blueprint, API configuration, database and listening port." };
  console.error(JSON.stringify(failure));
  process.exitCode = 1;
});
