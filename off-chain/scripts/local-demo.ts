import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { deserializeAddress, guard, MeshWallet, mint, output, resolveNativeScriptHash, stringToHex, TxBuilder, YaciProvider } from "@meshsdk/core";
import { YaciApiChain } from "../src/api/chain.js";
import { hashPattern, refPattern, type AuthorizationAccess, type Preparation, type Transition } from "../src/api/contracts.js";
import { FundingReferences } from "../src/api/deposits.js";
import { createApi } from "../src/api/http.js";
import { EscrowService } from "../src/api/service.js";
import { waitForTx } from "../src/node.js";

type Role = "renter" | "provider";
const roles = ["renter", "provider"] as const;
const transitions = ["return", "refund", "dispute", "resolve"] as const;
const roleField = { type: "string", enum: roles };
const hashField = { type: "string", pattern: hashPattern };
const refField = { type: "string", pattern: refPattern };
const strict = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const frontend = fileURLToPath(new URL("../../frontend/", import.meta.url));

function localYaciUrls() {
  const network = process.env.GAUCHOBOND_NETWORK;
  if (process.env.GAUCHOBOND_LOCAL_DEMO !== "1" || (network && network !== "local")) throw new Error("Local demo mode is unavailable");
  const indexer = new URL(process.env.INDEXER_URL ?? "");
  const admin = new URL(process.env.YACI_ADMIN_URL ?? "");
  const bridge = /^(?:127\.0\.0\.1|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
  if (!bridge.test(indexer.hostname) || indexer.hostname !== admin.hostname ||
      indexer.port !== "8080" || indexer.pathname !== "/api/v1/" || admin.port !== "10000" || admin.pathname !== "/" ||
      [indexer, admin].some((url) => url.protocol !== "http:" || url.username || url.password || url.search || url.hash)) {
    throw new Error("Demo requires the private Yaci bridge");
  }
  return { indexer, admin };
}

async function demoWallet(provider: YaciProvider, name: string) {
  const key = MeshWallet.brew();
  const words = typeof key === "string" ? key.trim().split(/\s+/) : key;
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of ["10", "100", "100"]) await provider.addressTopup(address, ada);
  return { wallet, public: { name, address, keyHash: deserializeAddress(address).pubKeyHash } };
}

async function childExit(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode) return child.exitCode;
  return new Promise<number | null>((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
}

async function run() {
  const { indexer, admin } = localYaciUrls();
  const chain = new YaciApiChain(indexer);
  const { input, identity } = await chain.identifyNetwork("local");
  const provider = new YaciProvider(indexer.href, admin.href);
  const wallets = { renter: await demoWallet(provider, "Demo renter"), provider: await demoWallet(provider, "Demo provider") };
  const script = { type: "sig" as const, keyHash: wallets.renter.public.keyHash };
  const policyId = resolveNativeScriptHash(script);
  const assetName = stringToHex("DEV-WEB-MOCK-USD");
  const address = wallets.renter.public.address;
  const assetUnit = policyId + assetName;
  const mintTx = await new TxBuilder({ provider, network: input }).build([
    mint.native({ script, assets: { [assetName]: 500_000_000n } }), guard.pubKey({ address }),
    output({ address, value: { lovelace: 4_000_000n, [assetUnit]: 500_000_000n } }),
  ], { payer: address });
  await mintTx.sign({ signers: wallets.renter.wallet, partial: false });
  await mintTx.submit();
  await waitForTx(provider, mintTx.txHash, address, 45_000);
  console.info(`DEV003 MOCK_MINT ${mintTx.txHash}`);

  const api = createApi(new EscrowService(chain, new FundingReferences(":memory:", identity), input, "local", { policyId, assetName }));
  const demo = Fastify({ bodyLimit: 4096, ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
  const browserTest = process.argv.includes("--browser-test");
  const testMode = browserTest || process.argv.includes("--test");
  const port = process.env.GAUCHOBOND_WEB_PORT ?? (testMode ? "5175" : "5173");
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) throw new Error("Invalid frontend port");
  const web = `http://127.0.0.1:${port}`;
  const access = randomBytes(32).toString("hex");
  const authorized = new Map<string, Preparation>();
  let vite: ChildProcess | undefined;
  let tests: ChildProcess | undefined;
  let finish: (() => void) | undefined;
  const interrupted = new Promise<void>((resolve) => { finish = resolve; });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => finish?.());

  demo.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers["x-gauchobond-demo"] !== access || (request.headers.origin && request.headers.origin !== web)) {
      return reply.code(403).send({ error: { code: "DEMO_ACCESS", message: "Open the local demo workspace." } });
    }
  });
  demo.setErrorHandler((error, _request, reply) => {
    const status = error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 503;
    return reply.code(status).send({ error: { code: "DEMO_REQUEST", message: status < 500 ? "Invalid local demo request." : "The local demo could not complete this request." } });
  });
  demo.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-GauchoBond-Server-Time", String(Date.now()));
    return payload;
  });

  try {
    const apiUrl = await api.listen({ host: "127.0.0.1", port: 0 });
    const call = async (path: string, body?: object) => {
      const response = await fetch(`${apiUrl}${path}`, { signal: AbortSignal.timeout(25_000),
        ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      return { status: response.status, result: await response.json() };
    };

    function remember(result: Preparation) {
      for (const [hash, item] of authorized) if (Date.parse(item.expiresAt) <= Date.now()) authorized.delete(hash);
      if (result.authorizationToken) authorized.set(result.bodyHash, result);
    }

    demo.get("/local-demo/participants", async () => ({ renter: wallets.renter.public, provider: wallets.provider.public }));
    demo.post<{ Body: { quantity: string } }>("/local-demo/fund", { schema: { body: strict({ quantity: { type: "string", pattern: "^[1-9][0-9]{0,19}$" } }) } }, async (request, reply) => {
      const { status, result } = await call("/v1/deposits/prepare", { renter: address, provider: wallets.provider.public.address, quantity: request.body.quantity });
      if (status === 200) remember(result);
      return reply.code(status).send(result);
    });
    demo.post<{ Body: { role: Role; id: string; action: Transition; currentRef: string } }>("/local-demo/prepare", { schema: { body: strict({ role: roleField, id: refField, action: { type: "string", enum: transitions }, currentRef: refField }) } }, async (request, reply) => {
      const { id, role, action, currentRef } = request.body;
      const path = `/v1/deposits/${encodeURIComponent(id)}`;
      const deposit = await call(path);
      if (deposit.status !== 200) return reply.code(deposit.status).send(deposit.result);
      if (deposit.result.terms?.renter !== address || deposit.result.terms?.provider !== wallets.provider.public.address) {
        return reply.code(403).send({ error: { code: "DEMO_SCOPE", message: "The deposit is outside this demo's participants." } });
      }
      const { status, result } = await call(`${path}/${action}/prepare`, { payer: wallets[role].public.address, currentRef });
      if (status === 200) remember(result);
      return reply.code(status).send(result);
    });
    const signatureRequest = strict({ role: roleField, bodyHash: hashField, authorization: strict({ depositId: refField, token: hashField }) });
    demo.post<{ Body: { role: Role; bodyHash: string; authorization?: AuthorizationAccess } }>("/local-demo/sign", { schema: { body: { ...signatureRequest, required: ["role", "bodyHash"] } } }, async (request, reply) => {
      const { bodyHash, role, authorization } = request.body;
      const plan = authorized.get(bodyHash);
      const signer = wallets[role];
      if (!plan || !authorization || authorization.depositId !== plan.depositId || authorization.token !== plan.authorizationToken ||
          !plan.requiredSigners.some(({ keyHash }) => keyHash === signer.public.keyHash)) {
        return reply.code(404).send({ error: { code: "DEMO_SCOPE", message: "This signer is unavailable for that demo preparation." } });
      }
      const fetched = await call(`/v1/transactions/${bodyHash}/preparation`);
      if (fetched.status !== 200) return reply.code(fetched.status).send(fetched.result);
      if (fetched.result.unsignedCbor !== plan.unsignedCbor || fetched.result.expiresAt !== plan.expiresAt || fetched.result.network !== "local") {
        return reply.code(409).send({ error: { code: "STALE_PLAN", message: "The demo preparation changed. Open a fresh review." } });
      }
      if ((await chain.tip()).slot >= plan.validity.invalidHereafter || Date.parse(plan.expiresAt) <= Date.now()) {
        return reply.code(409).send({ error: { code: "PREPARATION_EXPIRED", message: "The demo preparation expired. Prepare a new transaction." } });
      }
      if (plan.currentRef) {
        const deposit = await call(`/v1/deposits/${encodeURIComponent(plan.depositId)}`);
        if (deposit.status !== 200) return reply.code(deposit.status).send(deposit.result);
        if (deposit.result.currentRef !== plan.currentRef) return reply.code(409).send({ error: { code: "STALE_PLAN", message: "Refresh the demo deposit." } });
      }
      return { witnessSet: await signer.wallet.signTxWitnesses(plan.unsignedCbor, [signer.public.keyHash]) };
    });

    const demoUrl = await demo.listen({ host: "127.0.0.1", port: 0 });
    vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--port", port], {
      cwd: frontend, stdio: "inherit", env: { ...process.env, VITE_GAUCHOBOND_API_URL: "/api", VITE_GAUCHOBOND_DEMO: "1",
        VITE_GAUCHOBOND_NETWORK: "local", VITE_GAUCHOBOND_ASSET_UNIT: assetUnit, VITE_GAUCHOBOND_ASSET_SYMBOL: "USD", VITE_GAUCHOBOND_ASSET_DECIMALS: "6",
        GAUCHOBOND_DEMO_TARGET: demoUrl, GAUCHOBOND_WEB_API_TARGET: apiUrl, GAUCHOBOND_DEMO_ACCESS: access },
    });
    const exits = childExit(vite);
    const wait = async () => {
      for (let i = 0; i < 50; i++) {
        try {
          const response = await fetch(`${web}/local-demo/participants`, { signal: AbortSignal.timeout(800) });
          if (response.ok && (await response.json()).renter?.address === address) return true;
        } catch { /* Vite may still be starting. */ }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error("Frontend did not start");
    };
    if (!await Promise.race([wait(), exits.then(() => false), interrupted.then(() => false)])) throw new Error("The demo stopped before the frontend was ready");
    console.info(`Local Yaci demo ready at ${web}`);
    if (testMode) {
      const args = browserTest
        ? ["node_modules/@playwright/test/cli.js", "test", "--config", "playwright.config.ts"]
        : ["node_modules/vitest/vitest.mjs", "run", "--disableConsoleIntercept", "src/demo.integration.test.tsx"];
      tests = spawn(process.execPath, args, {
        cwd: frontend, stdio: "inherit", env: { ...process.env, DEV003_WEB_URL: web, DEV003_SIGNER_URL: demoUrl,
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? "0",
          VITE_GAUCHOBOND_NETWORK: "local", VITE_GAUCHOBOND_ASSET_UNIT: assetUnit, VITE_GAUCHOBOND_ASSET_SYMBOL: "USD", VITE_GAUCHOBOND_ASSET_DECIMALS: "6" },
      });
      const code = await Promise.race([childExit(tests), exits.then(() => 1), interrupted.then(() => 130)]);
      if (code !== 0) process.exitCode = code ?? 1;
    } else await Promise.race([interrupted, exits]);
  } finally {
    for (const child of [tests, vite]) {
      if (child && child.exitCode === null && !child.signalCode) { child.kill("SIGTERM"); await childExit(child); }
    }
    await Promise.all([demo.close(), api.close()]);
  }
}

void run().catch(() => { console.error("The GauchoBond local demo could not start or complete. Check the local Yaci and frontend configuration."); process.exitCode = 1; });
