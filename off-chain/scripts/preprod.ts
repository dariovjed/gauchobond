import { unlinkSync } from "node:fs";
import { open, readFile, writeFile, rename, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cst, deserializeAddress, guard, mConStr, mint, output, resolveNativeScriptHash, spend, stringToHex, TxBuilder, validity } from "@meshsdk/core";
import { escrowRedeemerIndex, EscrowTransactions } from "../src/escrow.js";
import { KoiosApiChain } from "../src/api/koios.js";
import { readProviderConfig } from "../src/api/config.js";
import { formatRef, parseRef, type DepositView, type Preparation, type Transition } from "../src/api/contracts.js";
import { FundingReferences } from "../src/api/deposits.js";
import { createApi } from "../src/api/http.js";
import { EscrowService } from "../src/api/service.js";
import { preprodDirectory, preprodWallets, requirePreprod } from "./preprod-wallets.js";

type Checkpoint = { hash: string; expectedOutputRef: string; depositId?: string };
class ValidationError extends Error {}
const evidenceFile = join(preprodDirectory, "public-validation.json");
const lockPath = join(preprodDirectory, "validation.lock");
let lock: FileHandle | undefined;
const assetName = stringToHex("GB-PREPROD-TEST");
const reserve = 4_000_000n;

async function journal() {
  let state: Record<string, Checkpoint>;
  try { state = JSON.parse(await readFile(evidenceFile, "utf8")); }
  catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
    state = {};
  }
  return {
    state,
    async checkpoint(label: string, record: Checkpoint) {
      state[label] = record;
      const file = `${evidenceFile}.${process.pid}.tmp`;
      await writeFile(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      await rename(file, evidenceFile);
    },
  };
}

async function waitForConfirmation(chain: KoiosApiChain, hash: string) {
  const end = Date.now() + 210_000;
  while (Date.now() < end) {
    const found = await chain.transaction(hash);
    if (found) {
      if (!found.valid) throw new ValidationError(`Transaction ${hash} was indexed as invalid.`);
      return found;
    }
    await delay(10_000);
  }
  throw new ValidationError(`Confirmation pending for ${hash}. Rerun to check the same signed body before rebuilding.`);
}

async function main() {
  requirePreprod();
  const mode = process.argv[2] ?? "status";
  if (!['status', 'validate'].includes(mode)) throw new ValidationError("Use status or validate.");
  const config = readProviderConfig(process.env);
  if (config.provider !== "koios") throw new ValidationError("Select the Preprod Koios provider.");
  const chain = new KoiosApiChain(config.indexerUrl, config.token);
  const { input, identity } = await chain.identifyNetwork("preprod");
  const tip = await chain.ready();
  const wallets = await preprodWallets();
  const escrow = new EscrowTransactions(chain, input);
  const scriptHash = deserializeAddress(escrow.address).scriptHash;
  const renterKey = deserializeAddress(wallets.renter.address).pubKeyHash;
  const providerKey = deserializeAddress(wallets.provider.address).pubKeyHash;
  const native = { type: "sig" as const, keyHash: renterKey };
  const policyId = resolveNativeScriptHash(native);
  const asset = { policyId, assetName };
  const unit = policyId + assetName;
  const balance = async (role: "renter" | "provider") => {
    const utxos = await chain.fetchAddressUTxOs(wallets[role].address);
    return utxos.reduce((sum, utxo) => sum + BigInt(utxo.output.amount.find((item) => item.unit === "lovelace")?.quantity ?? "0"), 0n);
  };
  const [renterFunds, providerFunds] = await Promise.all([balance("renter"), balance("provider")]);
  console.info(JSON.stringify({ network: "preprod", magic: 1, tip, validator: "escrow.escrow.spend", scriptHash, scriptAddress: escrow.address,
    testAsset: { ...asset, decimals: 6 }, renter: { address: wallets.renter.address, lovelace: renterFunds.toString() },
    provider: { address: wallets.provider.address, lovelace: providerFunds.toString() } }));
  if (mode === "status") return;

  try { lock = await open(lockPath, "wx", 0o600); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      throw new ValidationError("A Preprod validation run owns the checkpoint lock. Check that run before restarting.");
    }
    throw error;
  }
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  process.once("exit", () => { if (lock) unlinkSync(lockPath); });

  const evidence = await journal();
  const builder = new TxBuilder({ network: input, provider: chain });
  async function recorded(label: string, start: () => Promise<Checkpoint>) {
    const record = evidence.state[label] ?? await start();
    const confirmed = await waitForConfirmation(chain, record.hash);
    console.info(JSON.stringify({ label, ...record, block: confirmed.blockHeight, slot: confirmed.slot }));
    return { ...record, confirmed };
  }

  const bootstrap = await recorded("REFERENCE_AND_TEST_ASSET", async () => {
    if (renterFunds < 35_000_000n) throw new ValidationError("Faucet funding pending. The renter needs at least 35 Preprod test ADA for deployment, separate collateral and both participants' fees.");
    const deploymentAddress = cst.EnterpriseAddress.fromCredentials(0, { type: cst.Cardano.CredentialType.KeyHash, hash: cst.Hash28ByteBase16(renterKey) }).toAddress().toBech32();
    const draft = await builder.build([
      mint.native({ script: native, assets: { [assetName]: 50_000_000n } }), guard.pubKey({ address: wallets.renter.address }),
      output({ address: deploymentAddress, value: {}, scriptRef: escrow.script, label: "validator" }),
      output({ address: wallets.renter.address, value: { lovelace: reserve, [unit]: 50_000_000n } }),
      output({ address: wallets.renter.address, value: { lovelace: 5_000_000n } }),
      output({ address: wallets.provider.address, value: { lovelace: 5_000_000n } }),
      output({ address: wallets.provider.address, value: { lovelace: 7_000_000n } }),
      validity({ invalidHereafter: (await chain.tip()).slot + 300 }),
    ], { payer: wallets.renter.address, signal: AbortSignal.timeout(30_000) });
    const reference = draft.outputs.find(({ label }) => label === "validator");
    if (!reference) throw new ValidationError("The bootstrap body has no reference-script output.");
    await draft.sign({ signers: wallets.renter.wallet, partial: false });
    const record = { hash: draft.txHash, expectedOutputRef: formatRef(reference) };
    await evidence.checkpoint("REFERENCE_AND_TEST_ASSET", record);
    await draft.submit({ signal: AbortSignal.timeout(15_000) });
    return record;
  });
  const reference = bootstrap.confirmed.outputs.find(({ input }) => formatRef(input) === bootstrap.expectedOutputRef);
  if (reference?.output.scriptHash !== scriptHash || !reference.output.scriptRef) throw new ValidationError("The confirmed reference script differs from the compiled validator.");
  if (!bootstrap.confirmed.outputs.some(({ output }) => output.amount.some(({ unit: name, quantity }) => name === unit && quantity === "50000000"))) {
    throw new ValidationError("The confirmed bootstrap does not contain the exact test asset mint.");
  }

  const database = process.env.GAUCHOBOND_API_DB ?? join(preprodDirectory, "validation.sqlite");
  const api = createApi(new EscrowService(chain, new FundingReferences(database, `${identity}:${unit}`), input, "preprod", asset));
  try {
    const origin = await api.listen({ host: "127.0.0.1", port: 0 });
    async function call<T>(path: string, body?: object, expected = 200): Promise<T> {
      const response = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(40_000),
        ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      const value = await response.json();
      if (response.status !== expected) throw new ValidationError(`Preprod validation API returned ${response.status} (${value.error?.code ?? "UNKNOWN"}).`);
      return value as T;
    }
    await call("/ready");
    const depositPath = (id: string) => `/v1/deposits/${encodeURIComponent(id)}`;
    const lookup = (id: string) => call<DepositView>(depositPath(id));

    async function signAndSubmit(label: string, draft: Preparation, missing = false) {
      const identities = [[renterKey, wallets.renter.wallet], [providerKey, wallets.provider.wallet]] as const;
      const witnessSets = await Promise.all(draft.requiredSigners.map(async ({ keyHash }) => {
        const signer = identities.find(([key]) => key === keyHash);
        if (!signer) throw new ValidationError("Unexpected signer in the prepared transaction.");
        return signer[1].signTxWitnesses(draft.unsignedCbor, [keyHash]);
      }));
      if (missing) {
        const result = await call<{ error: { code: string } }>("/v1/transactions/submit", { bodyHash: draft.bodyHash, witnessSets: [witnessSets[0]] }, 422);
        if (result.error.code !== "MISSING_SIGNATURES") throw new ValidationError("Expected the API to reject a unilateral resolution before submission.");
        console.info("PREPROD API_REJECTION unilateral-resolution MISSING_SIGNATURES");
      }
      const record = { hash: draft.bodyHash, expectedOutputRef: draft.expectedOutputRef, depositId: draft.depositId };
      await evidence.checkpoint(label, record);
      await call("/v1/transactions/submit", { bodyHash: draft.bodyHash, witnessSets }, 202);
      return record;
    }

    async function fund(label: string, amount: string) {
      const result = await recorded(label, async () => signAndSubmit(label, await call<Preparation>("/v1/deposits/prepare", {
        renter: wallets.renter.address, provider: wallets.provider.address, quantity: amount,
      })));
      const depositId = result.depositId!;
      const state = await lookup(depositId);
      if (!state.terms || state.terms.quantity !== amount || state.terms.reserveLovelace !== reserve.toString()) {
        throw new ValidationError("The confirmed funded deposit did not preserve the expected asset and reserve.");
      }
      return depositId;
    }

    async function transition(label: string, id: string, action: Transition, role: "renter" | "provider", missing = false) {
      const result = await recorded(label, async () => {
        const state = await lookup(id);
        if (!state.currentRef) throw new ValidationError("The confirmed deposit has no current escrow UTxO.");
        const draft = await call<Preparation>(`${depositPath(id)}/${action}/prepare`, { currentRef: state.currentRef, payer: wallets[role].address });
        const shared = await call<Preparation>(`/v1/transactions/${draft.bodyHash}/preparation`);
        if (shared.unsignedCbor !== draft.unsignedCbor) throw new ValidationError("The shared body differs from the prepared transaction.");
        return signAndSubmit(label, draft, missing);
      });
      const lookupAfter = await lookup(id);
      if (!lookupAfter.history.some((entry) => entry.operation === action && entry.transactionHash === result.hash)) {
        throw new ValidationError("The API did not track the confirmed escrow transition.");
      }
      return { ...result, view: lookupAfter };
    }

    async function assertPayout(settlement: Awaited<ReturnType<typeof transition>>, amount: string) {
      const payout = settlement.confirmed.outputs.find(({ input }) => formatRef(input) === settlement.expectedOutputRef);
      const previous = settlement.view.history.at(-2)?.outputRef;
      const values = new Map(payout?.output.amount.map(({ unit, quantity }) => [unit, quantity]));
      const live = await chain.fetchAddressUTxOs(escrow.address);
      if (settlement.view.state !== "settled" || settlement.view.currentRef !== null || settlement.view.settlementRef !== settlement.expectedOutputRef ||
          payout?.output.address !== wallets.renter.address || values.size !== 2 || values.get(unit) !== amount || values.get("lovelace") !== reserve.toString() ||
          !settlement.confirmed.inputs.some(({ input }) => formatRef(input) === previous) || live.some(({ input }) => formatRef(input) === previous)) {
        throw new ValidationError("The confirmed payout did not preserve the two exact values and consume its escrow UTxO.");
      }
      console.info(JSON.stringify({ payout: settlement.expectedOutputRef, mockUnits: amount, lovelace: reserve.toString(), consumed: previous }));
    }

    const refundId = await fund("REFUND_FUNDED", "12500000");
    await transition("RETURN_CONFIRMED", refundId, "return", "provider");
    await assertPayout(await transition("MUTUAL_REFUND", refundId, "refund", "renter"), "12500000");

    const disputeId = await fund("DISPUTE_FUNDED", "7500000");
    const opened = await transition("DISPUTE_OPENED", disputeId, "dispute", "provider");
    if (!evidence.state.DISPUTE_RESOLVED && opened.view.currentRef) {
      const ref = parseRef(opened.view.currentRef);
      const own = (await chain.fetchAddressUTxOs(escrow.address)).find(({ input }) => formatRef(input) === opened.view.currentRef);
      if (!own) throw new ValidationError("The disputed input is no longer available.");
      let rejected = false;
      try {
        await escrow.buildUnsigned([
          spend.plutus({ utxo: own, script: escrow.script, redeemer: { data: mConStr(escrowRedeemerIndex.resolveDispute, []) } }), guard.pubKey({ address: wallets.renter.address }),
          output({ address: wallets.renter.address, value: { lovelace: reserve, [unit]: 7_500_000n }, datum: { type: "inline", data: mConStr(0, [ref.txHash, ref.outputIndex]) } }),
          validity({ invalidHereafter: (await chain.tip()).slot + 300 }),
        ], wallets.renter.address, AbortSignal.timeout(20_000));
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "EVALUATION_FAILED")) throw error;
        rejected = true;
      }
      if (!rejected) throw new ValidationError("Unilateral resolution unexpectedly passed script evaluation.");
      console.info("PREPROD EVALUATION_REJECTION unilateral-resolution; nothing submitted");
    }
    await assertPayout(await transition("DISPUTE_RESOLVED", disputeId, "resolve", "renter", true), "7500000");
  } finally { await api.close(); }
}

try { await main(); }
catch (error) {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^[A-Z_]{2,45}$/.test(error.code) ? ` (${error.code})` : "";
  console.error(error instanceof ValidationError ? error.message : `Preprod validation could not complete${code}. Review provider readiness and the public validation checkpoint.`);
  process.exitCode = 1;
} finally {
  if (lock) {
    await lock.close();
    await unlink(lockPath);
    lock = undefined;
  }
}
