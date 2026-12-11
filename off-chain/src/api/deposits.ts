import { createRequire } from "node:module";
import type { DatabaseSync as SqliteDatabase } from "node:sqlite";
import { deserializeAddress, deserializeDatum, mConStr, resolveDataHash, type UTxO } from "@meshsdk/core";
import { escrowRedeemerIndex, type EscrowDeposit, type EscrowRef, type EscrowTransactions } from "../escrow.js";
import { type ApiChain, type ChainTransaction } from "./chain.js";
import { ApiError, chainUnavailable, formatRef, lineageUnavailable, parseRef, permitsTransition, type AssetId, type DepositTermsDto, type DepositView, type HistoryEntry, type Transition } from "./contracts.js";

// Load the Node built-in without routing it through Vite's dependency resolver.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** Stores agreed funding references only. Every reported state is re-read from the chain. */
export class FundingReferences {
  private readonly db: SqliteDatabase;

  constructor(path: string, private readonly namespace: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS deposit_origins (
      namespace TEXT NOT NULL, id TEXT NOT NULL, expires INTEGER NOT NULL,
      PRIMARY KEY (namespace, id)
    ) STRICT`);
  }

  register(id: string, expires: number) {
    this.db.prepare("INSERT OR IGNORE INTO deposit_origins VALUES (?, ?, ?)").run(this.namespace, id, expires);
  }

  expiry(id: string) {
    return this.db.prepare("SELECT expires FROM deposit_origins WHERE namespace = ? AND id = ?")
      .get(this.namespace, id)?.expires as number | undefined;
  }

  close() { this.db.close(); }
}

export function termsDto(deposit: Omit<EscrowDeposit, "ref" | "state">): DepositTermsDto {
  const { renter, provider, policyId, assetName, quantity, reserveLovelace } = deposit;
  return { renter, provider, asset: { policyId, assetName }, quantity: quantity.toString(), reserveLovelace: reserveLovelace.toString() };
}

const redeemers = new Map<string, Transition>([
  [resolveDataHash(mConStr(escrowRedeemerIndex.confirmReturn, [])), "return"],
  [resolveDataHash(mConStr(escrowRedeemerIndex.refund, [])), "refund"],
  [resolveDataHash(mConStr(escrowRedeemerIndex.openDispute, [])), "dispute"],
  [resolveDataHash(mConStr(escrowRedeemerIndex.resolveDispute, [])), "resolve"],
]);

function matchingPayout(output: UTxO, current: EscrowDeposit): boolean {
  const { address, amount, plutusData, scriptHash, scriptRef } = output.output;
  if (address !== current.renter || !plutusData || scriptHash || scriptRef || amount.length !== 2) return false;
  const value = new Map(amount.map(({ unit, quantity }) => [unit, BigInt(quantity)]));
  if (value.get("lovelace") !== current.reserveLovelace ||
      value.get(current.policyId + current.assetName) !== current.quantity) return false;
  try {
    const data = deserializeDatum<{ constructor: bigint; fields: [{ bytes: string }, { int: bigint }] }>(plutusData);
    return data.constructor === 0n && data.fields.length === 2 &&
      data.fields[0].bytes === current.ref.txHash && data.fields[1].int === BigInt(current.ref.outputIndex);
  } catch {
    return false;
  }
}

function compareRefs(a: EscrowRef, b: EscrowRef) {
  return a.txHash === b.txHash ? a.outputIndex - b.outputIndex : a.txHash < b.txHash ? -1 : 1;
}

function evidence(transaction: ChainTransaction, terms: DepositTermsDto, escrow?: EscrowRef) {
  const inputs = transaction.inputs.filter(({ input }) => !escrow || compareRefs(input, escrow) !== 0);
  const first = inputs[0]?.output.address;
  const feeInputAddress = first && (first === terms.renter || first === terms.provider) && inputs.every(({ output }) => output.address === first) ? first : undefined;
  return { ...(transaction.confirmedAt && { confirmedAt: transaction.confirmedAt }), ...(feeInputAddress && { feeInputAddress }) };
}

export class DepositLineage {
  constructor(
    private readonly chain: ApiChain,
    private readonly escrow: EscrowTransactions,
    private readonly origins: FundingReferences,
    private readonly asset: AssetId,
  ) {}

  private readEscrow(output: UTxO): EscrowDeposit | undefined {
    if (output.output.address !== this.escrow.address || output.output.scriptHash || output.output.scriptRef) return undefined;
    try {
      return this.escrow.decodeOutput(output);
    } catch {
      // Unrelated outputs at the script address may have missing or malformed datums.
      return undefined;
    }
  }

  async lookup(id: string): Promise<DepositView> {
    const root = parseRef(id);
    const expiry = this.origins.expiry(id);
    if (expiry === undefined) throw new ApiError(404, "DEPOSIT_NOT_FOUND", "This funding reference is not registered.");
    const funding = await this.chain.transaction(root.txHash);
    if (!funding) {
      if ((await this.chain.tip()).slot >= expiry) {
        throw new ApiError(404, "DEPOSIT_NOT_FOUND", "Funding did not confirm before the validity interval ended.");
      }
      return { id, state: "pending", currentRef: null, settlementRef: null, terms: null, history: [] };
    }
    const rootOutput = funding.outputs.find(({ input }) => compareRefs(input, root) === 0);
    const initial = funding.valid && rootOutput ? this.readEscrow(rootOutput) : undefined;
    if (!initial || initial.state !== "funded" || initial.policyId !== this.asset.policyId || initial.assetName !== this.asset.assetName) {
      throw lineageUnavailable();
    }

    let deposit: EscrowDeposit = initial;
    const terms = termsDto(initial);
    const history: HistoryEntry[] = [{ operation: "fund", transactionHash: root.txHash, outputRef: id, ...evidence(funding, terms) }];
    const unspent = new Set((await this.chain.fetchAddressUTxOs(this.escrow.address)).map(({ input }) => formatRef(input)));
    const transactions = new Map<string, ChainTransaction>();
    const scriptHash = deserializeAddress(this.escrow.address).scriptHash;
    while (!unspent.has(formatRef(deposit.ref))) {
      if (transactions.size === 0) {
        const candidates = (await this.chain.addressHistory(this.escrow.address, funding.blockHeight)).filter((txHash) => txHash !== root.txHash);
        // Bound concurrent requests to the indexer when reconstructing older histories.
        for (let offset = 0; offset < candidates.length; offset += 8) {
          const page = await Promise.all(candidates.slice(offset, offset + 8).map((txHash) => this.chain.transaction(txHash)));
          for (const transaction of page) {
            if (!transaction) throw chainUnavailable();
            transactions.set(transaction.hash, transaction);
          }
        }
      }
      const current = deposit;
      const consumers = [...transactions.values()].filter(({ valid, inputs }) =>
        valid && inputs.some(({ input }) => compareRefs(input, current.ref) === 0));
      if (consumers.length !== 1) throw lineageUnavailable();
      const spend = consumers[0];
      const sortedInputs = spend.inputs.map(({ input }) => input).sort(compareRefs);
      const index = sortedInputs.findIndex((input) => compareRefs(input, current.ref) === 0);
      const redeemer = await this.chain.spendRedeemer(spend.hash, index, scriptHash);
      const operation = redeemer && redeemers.get(redeemer);
      if (!operation || !permitsTransition(current.state, operation)) throw lineageUnavailable();

      if (operation === "refund" || operation === "resolve") {
        const payouts = spend.outputs.filter((output) => matchingPayout(output, current));
        if (payouts.length !== 1) throw lineageUnavailable();
        const settlementRef = formatRef(payouts[0].input);
        history.push({ operation, transactionHash: spend.hash, outputRef: settlementRef, ...evidence(spend, terms, current.ref) });
        return { id, state: "settled", currentRef: null, settlementRef, terms, history };
      }

      const nextState = operation === "return" ? "returned" : "disputed";
      const successors = spend.outputs.flatMap((output) => {
        const next = this.readEscrow(output);
        return next && next.state === nextState && next.renter === current.renter && next.provider === current.provider &&
          next.policyId === current.policyId && next.assetName === current.assetName && next.quantity === current.quantity &&
          next.reserveLovelace === current.reserveLovelace ? [next] : [];
      });
      if (successors.length !== 1 || spend.hash === current.ref.txHash || history.some((step) => step.transactionHash === spend.hash)) {
        throw lineageUnavailable();
      }
      deposit = successors[0];
      history.push({ operation, transactionHash: spend.hash, outputRef: formatRef(deposit.ref), ...evidence(spend, terms, current.ref) });
    }
    return { id, state: deposit.state, currentRef: formatRef(deposit.ref), settlementRef: null, terms, history };
  }
}
