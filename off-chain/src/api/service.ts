import { randomBytes, timingSafeEqual } from "node:crypto";
import { cst, deserializeAddress, networkConfig, ProviderError, TxBuilder, validity, type BuiltTx, type NetworkInput, type TxPart } from "@meshsdk/core";
import { DEFAULT_ESCROW_RESERVE, escrowPaymentAddress, EscrowTransactions, type EscrowTransition } from "../escrow.js";
import type { ApiChain } from "./chain.js";
import {
  ApiError, chainUnavailable, formatRef, parseRef, permitsTransition,
  type ApiNetwork, type AssetId, type Confirmation, type DepositTermsDto, type FundingBody,
  type AuthorizationAccess, type AuthorizationProgress, type AuthorizationRequest, type Operation, type ParticipantDeposits, type Preparation, type SubmissionBody, type Transition, type TransitionBody, type WalletBalance,
} from "./contracts.js";
import { DepositLineage, type FundingReferences } from "./deposits.js";

const ttlMs = 5 * 60_000;
const maxPlans = 256;

type Submission = { hash: string; status: "submitted" | "confirmed"; duplicate: boolean };
type Plan = {
  tx: BuiltTx;
  draft: Preparation;
  expiresAt: number;
  token: string;
  witnesses: Map<string, string>;
  delivery?: Promise<Submission>;
  sent?: Submission;
};

function positiveAmount(value: string): bigint {
  const amount = BigInt(value);
  if (amount <= 0n || amount > 2n ** 64n - 1n) throw new ApiError(400, "INVALID_AMOUNT", "Use a positive decimal amount within the native asset range.");
  return amount;
}

function keyAddress(text: string) {
  try { return escrowPaymentAddress(text, 0); }
  catch { throw new ApiError(400, "INVALID_ADDRESS", "Use a key-controlled base or enterprise address on the configured test network."); }
}

function transitionRequest(operation: Transition, payer: string, terms: DepositTermsDto): EscrowTransition {
  const isRenter = payer === terms.renter;
  const isProvider = payer === terms.provider;
  if (!(isProvider || (operation !== "return" && isRenter))) {
    throw new ApiError(400, "INVALID_PAYER", "The payer address must match an eligible participant in the funding datum.");
  }
  switch (operation) {
    case "return": return { action: "confirmReturn" };
    case "refund": return { action: "refund" };
    case "dispute": return { action: "openDispute", openedBy: isRenter ? "renter" : "provider" };
    case "resolve": return { action: "resolveDispute" };
  }
}

function stale(message = "The inputs have changed. Refresh the deposit or payer wallet and prepare a new transaction.") {
  return new ApiError(409, "STALE_PLAN", message);
}

function expired() {
  return new ApiError(409, "PREPARATION_EXPIRED", "This preparation expired. Prepare a new body and collect new signatures.");
}

function buildFailure(error: unknown): never {
  if (error instanceof ApiError) throw error;
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const provider = ProviderError.is(error) ? error : error instanceof Error && ProviderError.is(error.cause) ? error.cause : undefined;
  if (provider && (code !== "EVALUATION_FAILED" || ["unavailable", "unauthorized", "rateLimited"].includes(provider.kind))) throw chainUnavailable();
  if (code === "ABORTED") throw chainUnavailable();
  if (code === "EVALUATION_FAILED") throw new ApiError(422, "EVALUATION_FAILED", "The provider could not evaluate the escrow transaction. Refresh the inputs before rebuilding.");
  if (typeof code === "string") {
    throw new ApiError(422, "BUILD_FAILED", "Could not balance the escrow transaction. Check the payer's assets, ADA and separate collateral.");
  }
  throw error;
}

export class EscrowService {
  private readonly escrow: EscrowTransactions;
  private readonly lineage: DepositLineage;
  private readonly builder: TxBuilder;
  private readonly plans = new Map<string, Plan>();
  private readonly lifetimeSlots: number;

  constructor(
    private readonly chain: ApiChain,
    private readonly origins: FundingReferences,
    input: NetworkInput,
    readonly network: ApiNetwork,
    readonly asset: AssetId,
  ) {
    this.escrow = new EscrowTransactions(chain, input);
    this.lineage = new DepositLineage(chain, this.escrow, origins, asset);
    this.builder = new TxBuilder({ provider: chain, network: input });
    this.lifetimeSlots = Math.max(1, Math.floor(ttlMs / networkConfig(input).slotConfig.slotLength));
  }

  ready() { return this.chain.ready(); }

  lookup(id: string) { return this.lineage.lookup(id); }

  async discover(value: string, page: number): Promise<ParticipantDeposits> {
    const address = keyAddress(value);
    return { address, network: this.network, asset: this.asset, ...await this.lineage.discover(address, page) };
  }

  async balance(value: string): Promise<WalletBalance> {
    const address = keyAddress(value);
    const unit = this.asset.policyId + this.asset.assetName;
    let quantity = 0n, lovelace = 0n, adaOnlyLovelace = 0n;
    for (const { output } of await this.chain.fetchAddressUTxOs(address)) {
      if (output.address !== address) throw chainUnavailable();
      for (const amount of output.amount) {
        if (!/^\d+$/.test(amount.quantity)) throw chainUnavailable();
        if (amount.unit === unit) quantity += BigInt(amount.quantity);
        if (amount.unit === "lovelace") {
          lovelace += BigInt(amount.quantity);
          if (output.amount.length === 1) adaOnlyLovelace += BigInt(amount.quantity);
        }
      }
    }
    return { network: this.network, address, asset: this.asset, quantity: String(quantity), lovelace: String(lovelace), adaOnlyLovelace: String(adaOnlyLovelace) };
  }

  close() { this.origins.close(); }

  async fund(body: FundingBody) {
    const renter = keyAddress(body.renter);
    const provider = keyAddress(body.provider);
    if (deserializeAddress(renter).pubKeyHash === deserializeAddress(provider).pubKeyHash) {
      throw new ApiError(400, "INVALID_PARTICIPANTS", "Renter and provider must use distinct payment keys.");
    }
    const quantity = positiveAmount(body.quantity);
    const reserve = body.reserveLovelace === undefined ? DEFAULT_ESCROW_RESERVE : positiveAmount(body.reserveLovelace);
    const parts = this.escrow.fundingParts({ renter, provider, ...this.asset, quantity }, reserve);
    return this.prepare("fund", renter, parts, {
      renter, provider, asset: this.asset, quantity: quantity.toString(), reserveLovelace: reserve.toString(),
    });
  }

  async transition(id: string, operation: Transition, body: TransitionBody) {
    parseRef(body.currentRef);
    const deposit = await this.lineage.lookup(id);
    if (deposit.state === "pending" || deposit.state === "settled" || !deposit.terms || !deposit.currentRef) {
      throw new ApiError(409, "INVALID_STATE", "The deposit has no live escrow output.");
    }
    if (deposit.currentRef !== body.currentRef) throw stale();
    const payer = keyAddress(body.payer);
    const transition = transitionRequest(operation, payer, deposit.terms);
    if (!permitsTransition(deposit.state, operation)) {
      throw new ApiError(409, "INVALID_STATE", "The requested operation is unavailable in the current escrow state.");
    }
    let parts: TxPart[];
    try {
      parts = await this.escrow.transitionParts(parseRef(deposit.currentRef), transition);
    } catch (error) {
      if (error instanceof Error && error.message === "Escrow output is spent or unavailable") throw stale();
      throw error;
    }
    return this.prepare(operation, payer, parts, deposit.terms, id, deposit.currentRef);
  }

  private async prepare(operation: Operation, payer: string, parts: TxPart[], terms: DepositTermsDto, id?: string, currentRef: string | null = null) {
    const [tip, utxos] = await Promise.all([this.chain.tip(), this.chain.fetchAddressUTxOs(payer)]);
    const invalidHereafter = tip.slot + this.lifetimeSlots;
    const label = operation === "refund" || operation === "resolve" ? "refund" : "escrow";
    let tx: BuiltTx;
    try {
      tx = await this.escrow.buildUnsigned([...parts, validity({ invalidHereafter })], { changeAddress: payer, utxos }, AbortSignal.timeout(15_000));
    } catch (error) { buildFailure(error); }
    const output = tx.outputs.find((item) => item.label === label);
    const reserve = output?.value.lovelace;
    if (!output || typeof reserve !== "bigint" || reserve !== BigInt(terms.reserveLovelace) ||
        output.value[terms.asset.policyId + terms.asset.assetName] !== BigInt(terms.quantity)) {
      throw new ApiError(422, "ESCROW_VALUE_CHANGED", "The builder could not preserve the exact requested escrow value. Choose an adequate ADA reserve.");
    }
    const expectedOutputRef = formatRef(output);
    const now = Date.now();
    const retained = this.plans.get(tx.txHash);
    if (retained) {
      if (retained.expiresAt <= now) throw expired();
      return retained.draft;
    }
    const draft: Preparation = {
      operation, network: this.network, depositId: id ?? expectedOutputRef, currentRef, expectedOutputRef,
      unsignedCbor: tx.tx, bodyHash: tx.txHash, requiredSigners: tx.signers.keys, terms, payer,
      feeLovelace: tx.fee.toString(), payerInputs: tx.selectedInputs.map(formatRef),
      collateral: tx.collateral ? { inputs: tx.collateral.inputs.map(formatRef), atRiskLovelace: tx.collateral.total.toString() } : null,
      validity: { invalidBefore: tx.validity?.invalidBefore ?? null, invalidHereafter },
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
    for (const [hash, plan] of this.plans) if (!plan.delivery && plan.expiresAt + ttlMs <= now) this.plans.delete(hash);
    if (this.plans.size >= maxPlans) throw new ApiError(429, "PLAN_LIMIT", "The API has too many active transaction preparations. Retry shortly.");
    const token = randomBytes(32).toString("hex");
    this.plans.set(tx.txHash, { tx, draft, token, witnesses: new Map(), expiresAt: now + ttlMs });
    return { ...draft, authorizationToken: token };
  }

  async preparation(hash: string): Promise<Preparation> {
    const plan = this.plans.get(hash);
    if (!plan) throw new ApiError(404, "PLAN_NOT_FOUND", "This preparation is unavailable. Ask the payer to prepare a fresh transaction.");
    await this.assertLive(plan);
    return plan.draft;
  }

  async status(hash: string): Promise<Confirmation> {
    const mined = await this.chain.transaction(hash);
    if (mined) return { hash, status: mined.valid ? "confirmed" : "invalid", blockHeight: mined.blockHeight, slot: mined.slot };
    return { hash, status: this.plans.get(hash)?.sent ? "submitted" : "unconfirmed", blockHeight: null, slot: null };
  }

  private authorized(hash: string, access: AuthorizationAccess) {
    const plan = this.plans.get(hash);
    if (!plan || plan.draft.depositId !== access.depositId || !/^[0-9a-f]{64}$/.test(access.token) ||
        !timingSafeEqual(Buffer.from(plan.token, "hex"), Buffer.from(access.token, "hex"))) {
      throw new ApiError(404, "PLAN_NOT_FOUND", "This sharing code does not match the deposit preparation.");
    }
    return plan;
  }

  async authorization(hash: string, access: AuthorizationRequest): Promise<AuthorizationProgress> {
    const plan = this.authorized(hash, access);
    if (access.witnessSet !== undefined) {
      if (plan.sent || plan.delivery) throw stale("This preparation is already being submitted.");
      await this.assertLive(plan);
      const { keyHash, witnessSet } = this.verifyPartialWitness(plan, access.witnessSet);
      if (plan.sent || plan.delivery) throw stale("This preparation is already being submitted.");
      if (plan.expiresAt <= Date.now()) throw expired();
      plan.witnesses.set(keyHash, witnessSet);
    }
    return { preparation: plan.draft, signedKeys: [...plan.witnesses.keys()], phase: plan.sent || plan.delivery ? "submitted" : plan.expiresAt <= Date.now() ? "expired" : "collecting" };
  }

  private verifyPartialWitness(plan: Plan, value: string) {
    let set: ReturnType<typeof cst.TransactionWitnessSet.fromCbor>;
    try { set = cst.TransactionWitnessSet.fromCbor(cst.HexBlob(value)); }
    catch { throw new ApiError(400, "INVALID_WITNESS_CBOR", "Provide a Cardano transaction witness encoded as CBOR hex."); }
    const pair = set.vkeys()?.values();
    const witness = pair?.length === 1 ? pair[0] : undefined;
    const key = witness && cst.Ed25519PublicKey.fromHex(witness.vkey());
    const keyHash = key?.hash().hex();
    if (!witness || !keyHash || !plan.draft.requiredSigners.some((signer) => signer.keyHash === keyHash) ||
        !key?.verify(cst.Ed25519Signature.fromHex(witness.signature()), cst.HexBlob(plan.draft.bodyHash))) {
      throw new ApiError(422, "INVALID_WITNESS", "Provide one valid required participant signature for this exact transaction body.");
    }
    // Keep only the verified key witness. A wallet cannot attach unrelated witness data to shared progress.
    const witnessSet = cst.TransactionWitnessSet.fromCore({ signatures: new Map([[witness.vkey(), witness.signature()]]) }).toCbor();
    return { keyHash, witnessSet };
  }

  async submit(body: SubmissionBody): Promise<Submission> {
    const plan = body.authorization ? this.authorized(body.bodyHash, body.authorization) : this.plans.get(body.bodyHash);
    if (!plan) throw new ApiError(404, "PLAN_NOT_FOUND", "Only a transaction prepared by this API can be submitted here.");
    if (!plan.sent && plan.expiresAt <= Date.now()) throw expired();
    const witnesses = body.authorization ? [...plan.witnesses.values()] : body.witnessSets ?? [];
    if (!witnesses.length) throw new ApiError(422, "MISSING_SIGNATURES", "Collect witnesses from every required signer before submitting.");
    const tx = await this.builder.restore(plan.tx.toJSON());
    try {
      for (const witness of witnesses) cst.TransactionWitnessSet.fromCbor(cst.HexBlob(witness));
    } catch {
      throw new ApiError(400, "INVALID_WITNESS_CBOR", "Provide Cardano transaction witness sets encoded as CBOR hex.");
    }
    try { await tx.addWitnesses(...witnesses); }
    catch { throw new ApiError(422, "INVALID_WITNESS", "A witness does not verify against this prepared transaction body."); }
    if (!tx.signedTx) {
      throw new ApiError(422, "MISSING_SIGNATURES", "Collect witnesses from every required signer before submitting.");
    }

    if (plan.sent) return { ...plan.sent, duplicate: true };
    if (plan.delivery) return { ...await plan.delivery, duplicate: true };
    const delivery = this.deliver(plan, tx);
    plan.delivery = delivery;
    try {
      const result = await delivery;
      plan.sent = result;
      return result;
    } finally { plan.delivery = undefined; }
  }

  private async deliver(plan: Plan, tx: BuiltTx): Promise<Submission> {
    const { draft } = plan;
    const indexed = await this.chain.transaction(tx.txHash);
    if (indexed && !indexed.valid) throw new ApiError(422, "INVALID_TRANSACTION", "The indexer reports this transaction as invalid.");
    if (!indexed) await this.assertLive(plan);
    // Record the origin before broadcast so an acknowledged or ambiguous delivery survives restart.
    if (draft.operation === "fund") this.origins.register(draft.depositId, draft.validity.invalidHereafter);
    if (indexed) return { hash: tx.txHash, status: "confirmed", duplicate: true };
    try { await tx.submit({ signal: AbortSignal.timeout(10_000) }); }
    catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "REJECTED") {
        throw new ApiError(422, "TX_REJECTED", "The ledger rejected this prepared transaction. Check its confirmation and rebuild if its inputs are stale.");
      }
      throw chainUnavailable();
    }
    return { hash: tx.txHash, status: "submitted", duplicate: false };
  }

  private async assertLive(plan: Plan) {
    if (plan.expiresAt <= Date.now()) throw expired();
    const { draft } = plan;
    const [tip, wallet] = await Promise.all([this.chain.tip(), this.chain.fetchAddressUTxOs(draft.payer)]);
    if (tip.slot >= draft.validity.invalidHereafter) throw expired();
    const liveWallet = new Set(wallet.map(({ input }) => formatRef(input)));
    if ([...draft.payerInputs, ...(draft.collateral?.inputs ?? [])].some((reference) => !liveWallet.has(reference))) throw stale();
    if (draft.currentRef && (await this.lineage.lookup(draft.depositId)).currentRef !== draft.currentRef) throw stale();
    if (plan.expiresAt <= Date.now()) throw expired();
  }
}
