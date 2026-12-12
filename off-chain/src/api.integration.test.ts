import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cst, deserializeAddress, guard, MeshWallet, mint, output, resolveNativeScriptHash, stringToHex, TxBuilder, YaciProvider } from "@meshsdk/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hasBundledBlueprint } from "./contract.js";
import { EscrowTransactions } from "./escrow.js";
import { waitForTx } from "./node.js";
import { YaciApiChain } from "./api/chain.js";
import { chainUnavailable, formatRef, parseRef, type AuthorizationProgress, type Confirmation, type DepositView, type ParticipantDeposits, type Preparation, type WalletBalance } from "./api/contracts.js";
import { FundingReferences } from "./api/deposits.js";
import { createApi } from "./api/http.js";
import { EscrowService } from "./api/service.js";

const indexer = process.env.INDEXER_URL;
const admin = process.env.YACI_ADMIN_URL;
const canRun = Boolean(indexer && admin && hasBundledBlueprint());
if (process.env.CARDANO_INIT_REQUIRE_DEVNET && !canRun) throw new Error("API integration requires the local Yaci endpoints and blueprint");

async function fundedWallet(provider: YaciProvider) {
  const key = MeshWallet.brew();
  const words = typeof key === "string" ? key.trim().split(/\s+/) : key;
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of ["10", "100", "100"]) await provider.addressTopup(address, ada);
  return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
}

(canRun ? describe : describe.skip)("GauchoBond HTTP escrow lifecycle on local Yaci", () => {
  let temp: string | undefined;
  let closeApi: (() => Promise<void>) | undefined;
  let startApi: () => Promise<void>;
  let base: string;
  let chain: YaciApiChain;
  let devnet: YaciProvider;
  let renter: Awaited<ReturnType<typeof fundedWallet>>;
  let provider: Awaited<ReturnType<typeof fundedWallet>>;
  let escrow: EscrowTransactions;
  let policyId: string;
  const assetName = stringToHex("DEV-API-MOCK-USD");
  const reserve = "4000000";

  beforeAll(async () => {
    assert(indexer && admin);
    temp = await mkdtemp(join(tmpdir(), "gauchobond-api-"));
    const database = join(temp, "origins.sqlite");
    chain = new YaciApiChain(new URL(indexer));
    const { input, identity } = await chain.identifyNetwork("local");
    devnet = new YaciProvider(indexer, admin);
    escrow = new EscrowTransactions(devnet, input);
    renter = await fundedWallet(devnet);
    provider = await fundedWallet(devnet);
    const script = { type: "sig" as const, keyHash: renter.keyHash };
    policyId = resolveNativeScriptHash(script);
    const mintMock = await new TxBuilder({ network: input, provider: devnet }).build([
      mint.native({ script, assets: { [assetName]: 50_000_000n } }),
      guard.pubKey({ address: renter.address }),
      output({ address: renter.address, value: { lovelace: 3_000_000n, [policyId + assetName]: 50_000_000n } }),
    ], { payer: renter.address });
    await mintMock.sign({ signers: renter.wallet, partial: false });
    await mintMock.submit();
    await waitForTx(devnet, mintMock.txHash, renter.address, 45_000);
    console.info(`DEV002 MOCK_MINT ${mintMock.txHash}`);
    console.info(`DEV002 MOCK_UNIT ${policyId}${assetName}`);
    startApi = async () => {
      const store = new FundingReferences(database, identity);
      const api = createApi(new EscrowService(chain, store, input, "local", { policyId, assetName }));
      closeApi = () => api.close();
      base = await api.listen({ port: 0, host: "127.0.0.1" });
    };
    await startApi();
  }, 120_000);

  afterAll(async () => {
    try { await closeApi?.(); }
    finally { if (temp) await rm(temp, { recursive: true, force: true }); }
  });

  async function request<T>(path: string, expected = 200, payload?: unknown): Promise<T> {
    const response = await fetch(base + path, {
      signal: AbortSignal.timeout(20_000),
      ...(payload !== undefined && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }),
    });
    const json = await response.json();
    expect(response.status, `${path} ${json.error?.code ?? ""}`).toBe(expected);
    return json as T;
  }

  const depositPath = (id: string) => `/v1/deposits/${encodeURIComponent(id)}`;
  const preparePath = (id: string, action: string) => `${depositPath(id)}/${action}/prepare`;
  const signedBy = (draft: Preparation, signer: typeof renter) => signer.wallet.signTxWitnesses(draft.unsignedCbor, [signer.keyHash]);
  const submit = (bodyHash: string, witnessSets: string[], expected = 202) =>
    request<{ hash: string; status: string; duplicate: boolean; error?: { code: string } }>("/v1/transactions/submit", expected, { bodyHash, witnessSets });
  const shared = (draft: Preparation) => ({ depositId: draft.depositId, token: draft.authorizationToken! });
  const sharePath = (draft: Preparation) => `/v1/transactions/${draft.bodyHash}/authorization`;

  async function confirm(hash: string, label: string) {
    await expect.poll(async () => (await request<Confirmation>(`/v1/transactions/${hash}`)).status, { timeout: 45_000, interval: 350 }).toBe("confirmed");
    console.info(`DEV002 ${label} ${hash}`);
  }

  async function fund(quantity: string, label: string) {
    const draft = await request<Preparation>("/v1/deposits/prepare", 200, { renter: renter.address, provider: provider.address, quantity });
    expect(draft).toMatchObject({ operation: "fund", depositId: draft.expectedOutputRef, currentRef: null, collateral: null,
      terms: { quantity, reserveLovelace: reserve, asset: { policyId, assetName } } });
    expect(draft.payerInputs.length).toBeGreaterThan(0);
    await request(depositPath(draft.depositId), 404);
    const witness = await signedBy(draft, renter);
    expect(await submit(draft.bodyHash, [witness])).toMatchObject({ hash: draft.bodyHash, duplicate: false });
    await confirm(draft.bodyHash, label);
    expect(await request<DepositView>(depositPath(draft.depositId))).toMatchObject({ state: "funded", currentRef: draft.depositId });
    return draft;
  }

  async function payout(draft: Preparation, consumed: string, amount: string) {
    const ref = parseRef(draft.expectedOutputRef);
    const confirmed = await chain.transaction(draft.bodyHash);
    assert(confirmed?.valid);
    expect(confirmed.inputs.map(({ input }) => formatRef(input))).toContain(consumed);
    const payout = confirmed.outputs.find(({ input }) => input.outputIndex === ref.outputIndex)?.output;
    expect(payout?.address).toBe(renter.address);
    expect(payout?.amount).toHaveLength(2);
    expect(payout?.amount).toEqual(expect.arrayContaining([{ unit: policyId + assetName, quantity: amount }, { unit: "lovelace", quantity: reserve }]));
    const live = (await chain.fetchAddressUTxOs(escrow.address)).map(({ input }) => formatRef(input));
    expect(live).not.toContain(consumed);
    expect(live).not.toContain(draft.depositId);
    expect(await request<DepositView>(depositPath(draft.depositId))).toMatchObject({
      id: draft.depositId, state: "settled", currentRef: null, settlementRef: draft.expectedOutputRef,
    });
    console.info(`DEV002 PAYOUT ${draft.expectedOutputRef} ${amount} mock units ${reserve} lovelace`);
  }

  it("uses real HTTP to fund, confirm return and settle after external witnesses on the exact body", async () => {
    await request("/health");
    expect(await request("/ready")).toMatchObject({ network: "local", status: "ready" });
    const deposit = await fund("12500000", "REFUND_FUND");
    const id = deposit.depositId;
    const open = { payer: renter.address, currentRef: id };
    expect(await request(preparePath(id, "refund"), 409, open)).toMatchObject({ error: { code: "INVALID_STATE" } });
    expect(await request(preparePath(id, "return"), 400, open)).toMatchObject({ error: { code: "INVALID_PAYER" } });

    const fake = await escrow.buildUnsigned(escrow.fundingParts({ renter: renter.address, provider: provider.address,
      policyId, assetName, quantity: 12_500_000n }), renter.address);
    await fake.sign({ signers: renter.wallet, partial: false });
    await fake.submit();
    await confirm(fake.txHash, "UNRELATED_LOOKALIKE");
    const fakeOutput = fake.outputs.find((item) => item.label === "escrow");
    assert(fakeOutput);
    const fakeRef = formatRef(fakeOutput);
    expect(await request(depositPath(fakeRef), 404)).toMatchObject({ error: { code: "DEPOSIT_NOT_FOUND" } });
    const discovery = (address: string) => `/v1/wallets/${address}/deposits`;
    for (const address of [renter.address, provider.address]) {
      const listed = await request<ParticipantDeposits>(discovery(address));
      expect(listed).toMatchObject({ network: "local", address, asset: { policyId, assetName }, nextPage: null });
      expect(listed.deposits.map(({ id }) => id)).toEqual([id]);
      expect(listed.deposits[0]).toEqual(await request(depositPath(id)));
      expect(listed.deposits[0]).not.toHaveProperty("authorizationToken");
      expect(listed.deposits[0]).not.toHaveProperty("label");
    }
    const outsider = cst.EnterpriseAddress.fromCredentials(0, { type: cst.Cardano.CredentialType.KeyHash, hash: cst.Hash28ByteBase16("11".repeat(28)) }).toAddress().toBech32();
    const mainnet = cst.EnterpriseAddress.fromCredentials(1, { type: cst.Cardano.CredentialType.KeyHash, hash: cst.Hash28ByteBase16("11".repeat(28)) }).toAddress().toBech32();
    expect(await request(discovery(outsider))).toMatchObject({ deposits: [], nextPage: null });
    expect(await request(discovery(mainnet), 400)).toMatchObject({ error: { code: "INVALID_ADDRESS" } });
    expect(await request(`${discovery(renter.address)}?page=0`, 400)).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(await request(preparePath(id, "return"), 409, { payer: provider.address, currentRef: fakeRef })).toMatchObject({ error: { code: "STALE_PLAN" } });

    const returning = await request<Preparation>(preparePath(id, "return"), 200, { payer: provider.address, currentRef: id });
    expect(returning.requiredSigners.map(({ keyHash }) => keyHash)).toEqual([provider.keyHash]);
    expect(returning.collateral?.inputs.length).toBeGreaterThan(0);
    await submit(returning.bodyHash, [await signedBy(returning, provider)]);
    await confirm(returning.bodyHash, "RETURN_CONFIRMED");
    expect(await request<DepositView>(depositPath(id))).toMatchObject({ state: "returned", currentRef: returning.expectedOutputRef });
    expect(await request(preparePath(id, "refund"), 409, open)).toMatchObject({ error: { code: "STALE_PLAN" } });

    const currentRef = returning.expectedOutputRef;
    const refund = await request<Preparation>(preparePath(id, "refund"), 200, { payer: renter.address, currentRef });
    const { authorizationToken, ...unsigned } = refund;
    expect(Boolean(authorizationToken)).toBe(true);
    const publicDraft = await request<Preparation>(`/v1/transactions/${refund.bodyHash}/preparation`);
    expect(publicDraft.authorizationToken).toBeUndefined();
    expect(publicDraft).toEqual(unsigned);
    expect(Date.parse(refund.expiresAt)).toBeGreaterThan(Date.now());
    const competing = await request<Preparation>(preparePath(id, "refund"), 200, { payer: provider.address, currentRef });
    const renterWitness = await signedBy(refund, renter);
    const providerWitness = await signedBy(refund, provider);
    const competingWitnesses = await Promise.all([signedBy(competing, renter), signedBy(competing, provider)]);
    expect(refund.bodyHash).not.toBe(competing.bodyHash);
    const scope = shared(refund);
    expect(await request(sharePath(refund), 404, { ...scope, depositId: fakeRef })).toMatchObject({ error: { code: "PLAN_NOT_FOUND" } });
    expect(await request(sharePath(competing), 404, scope)).toMatchObject({ error: { code: "PLAN_NOT_FOUND" } });
    expect(await request(sharePath(refund), 400, { ...scope, token: "invalid" })).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(await request(sharePath(refund), 422, { ...scope, witnessSet: competingWitnesses[0] })).toMatchObject({ error: { code: "INVALID_WITNESS" } });
    const first = await request<AuthorizationProgress>(sharePath(refund), 200, { ...scope, witnessSet: renterWitness });
    expect(first).toEqual({ preparation: unsigned, signedKeys: [renter.keyHash], phase: "collecting" });
    expect(await request("/v1/transactions/submit", 422, { bodyHash: refund.bodyHash, authorization: scope })).toMatchObject({ error: { code: "MISSING_SIGNATURES" } });
    expect((await submit(refund.bodyHash, [renterWitness], 422)).error?.code).toBe("MISSING_SIGNATURES");
    expect((await submit(refund.bodyHash, [providerWitness], 422)).error?.code).toBe("MISSING_SIGNATURES");
    expect((await submit(refund.bodyHash, [competingWitnesses[0], providerWitness], 422)).error?.code).toBe("INVALID_WITNESS");
    expect((await submit(refund.bodyHash, ["00"], 400)).error?.code).toBe("INVALID_WITNESS_CBOR");
    expect((await request<AuthorizationProgress>(sharePath(refund), 200, { ...scope, witnessSet: providerWitness })).signedKeys).toEqual([renter.keyHash, provider.keyHash]);
    const firstAndDuplicate = await Promise.all([
      request<{ duplicate: boolean }>("/v1/transactions/submit", 202, { bodyHash: refund.bodyHash, authorization: scope }),
      submit(refund.bodyHash, [providerWitness, renterWitness]),
    ]);
    expect(firstAndDuplicate.map(({ duplicate }) => duplicate).sort()).toEqual([false, true]);
    await confirm(refund.bodyHash, "MUTUAL_REFUND");
    await payout(refund, currentRef, "12500000");
    expect((await submit(competing.bodyHash, competingWitnesses, 409)).error?.code).toBe("STALE_PLAN");
    expect(await request(`/v1/transactions/${competing.bodyHash}/preparation`, 409)).toMatchObject({ error: { code: "STALE_PLAN" } });
    expect((await chain.fetchAddressUTxOs(escrow.address)).map(({ input }) => formatRef(input))).toContain(fakeRef);

    await closeApi?.();
    await startApi();
    expect(await request<DepositView>(depositPath(id))).toMatchObject({ state: "settled", history: [
      { operation: "fund" }, { operation: "return" }, { operation: "refund" },
    ] });
    expect(await request(depositPath(fakeRef), 404)).toMatchObject({ error: { code: "DEPOSIT_NOT_FOUND" } });
    expect(await request(discovery(provider.address))).toMatchObject({ deposits: [{ id, state: "settled", settlementRef: refund.expectedOutputRef }] });
  }, 180_000);

  it("locks an independent dispute until both participants authorize the full resolution", async () => {
    const deposit = await fund("7500000", "DISPUTE_FUND");
    const id = deposit.depositId;
    const dispute = await request<Preparation>(preparePath(id, "dispute"), 200, { payer: renter.address, currentRef: id });
    await submit(dispute.bodyHash, [await signedBy(dispute, renter)]);
    await confirm(dispute.bodyHash, "DISPUTE_OPENED");
    const currentRef = dispute.expectedOutputRef;
    const resolution = await request<Preparation>(preparePath(id, "resolve"), 200, { payer: renter.address, currentRef });
    const renterWitness = await signedBy(resolution, renter);
    expect((await submit(resolution.bodyHash, [renterWitness], 422)).error?.code).toBe("MISSING_SIGNATURES");
    expect(await request<Confirmation>(`/v1/transactions/${resolution.bodyHash}`)).toMatchObject({ status: "unconfirmed" });
    expect(await request<DepositView>(depositPath(id))).toMatchObject({ state: "disputed", currentRef, terms: { quantity: "7500000", reserveLovelace: reserve } });
    console.info("DEV002 API_REJECTION unilateral-dispute-resolution");
    await submit(resolution.bodyHash, [renterWitness, await signedBy(resolution, provider)]);
    await confirm(resolution.bodyHash, "DISPUTE_RESOLVED");
    await payout(resolution, currentRef, "7500000");
  }, 150_000);

  it("rejects expired shared signatures and reports exact indexed wallet holdings", async () => {
    const draft = await request<Preparation>("/v1/deposits/prepare", 200, { renter: renter.address, provider: provider.address, quantity: "1230000" });
    const witness = await signedBy(draft, renter);
    const access = shared(draft);
    await request(sharePath(draft), 200, { ...access, witnessSet: witness });
    const canonical = `/v1/transactions/${draft.bodyHash}/preparation`;
    const tip = vi.spyOn(chain, "tip");
    try {
      tip.mockRejectedValueOnce(chainUnavailable());
      expect(await request(canonical, 503)).toMatchObject({ error: { code: "PROVIDER_UNAVAILABLE" } });
      tip.mockResolvedValueOnce({ slot: draft.validity.invalidHereafter, blockHeight: 1 });
      expect(await request(canonical, 409)).toMatchObject({ error: { code: "PREPARATION_EXPIRED" } });
      expect(await request(canonical)).toMatchObject({ bodyHash: draft.bodyHash });
    } finally { tip.mockRestore(); }
    const mock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(draft.expiresAt) + 1);
    try {
      expect(await request(sharePath(draft), 200, access)).toMatchObject({ phase: "expired" });
      expect(await request(canonical, 409)).toMatchObject({ error: { code: "PREPARATION_EXPIRED" } });
      expect(await request(sharePath(draft), 409, { ...access, witnessSet: witness })).toMatchObject({ error: { code: "PREPARATION_EXPIRED" } });
      expect(await request("/v1/transactions/submit", 409, { bodyHash: draft.bodyHash, authorization: access })).toMatchObject({ error: { code: "PREPARATION_EXPIRED" } });
    } finally { mock.mockRestore(); }
    const actual = await chain.fetchAddressUTxOs(renter.address);
    const totals = new Map<string, bigint>();
    for (const { output } of actual) for (const { unit, quantity } of output.amount) totals.set(unit, (totals.get(unit) ?? 0n) + BigInt(quantity));
    expect(await request<WalletBalance>(`/v1/wallets/${renter.address}/balance`)).toMatchObject({ network: "local", address: renter.address,
      quantity: String(totals.get(policyId + assetName) ?? 0n), lovelace: String(totals.get("lovelace") ?? 0n) });
    expect(await request(depositPath(`${"0".repeat(64)}#0`), 404)).toMatchObject({ error: { code: "DEPOSIT_NOT_FOUND" } });
  }, 45_000);
});
