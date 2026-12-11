import { cst, KoiosProvider, ProviderError, resolveTxHash, type IEvaluator, type UTxO } from "@meshsdk/core";
import { confirmationTime, type ApiChain, type ChainTransaction } from "./chain.js";
import { chainUnavailable, hashPattern, lineageUnavailable } from "./contracts.js";

export const KOIOS_PREPROD = "https://preprod.koios.rest/api/v1/";
const start = 1654041600;
const txHashPattern = new RegExp(hashPattern);
const policyPattern = /^[0-9a-f]{56}$/;
const assetNamePattern = /^(?:[0-9a-f]{2}){0,32}$/;
const hex = /^(?:[0-9a-f]{2})+$/;

type Json = Record<string, unknown>;
type DecodedTx = ReturnType<typeof cst.deserializeTx>;

export function isKoiosPreprod(url: URL) { return url.href === KOIOS_PREPROD; }

function record(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw chainUnavailable();
  return value as Json;
}

function rows(value: unknown): Json[] {
  if (!Array.isArray(value)) throw chainUnavailable();
  return value.map(record);
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw chainUnavailable();
  return value;
}

function quantity(value: unknown): string {
  if (typeof value === "number") return String(integer(value));
  if (typeof value === "string" && /^[0-9]+$/.test(value)) return value;
  throw chainUnavailable();
}

function field(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw chainUnavailable();
  return value;
}

function indexedOutput(row: Json): UTxO {
  const address = row.address ?? record(row.payment_addr).bech32;
  if (typeof address !== "string") throw chainUnavailable();
  const reference = row.reference_script ? field(record(row.reference_script).hash, policyPattern) : undefined;
  const rawDatum = row.inline_datum ? record(row.inline_datum).bytes : undefined;
  const datum = rawDatum == null ? undefined : field(rawDatum, hex);
  const amounts = (row.asset_list == null ? [] : rows(row.asset_list)).map(({ policy_id, asset_name, quantity: count }) => ({
    unit: field(policy_id, policyPattern) + field(asset_name ?? "", assetNamePattern), quantity: quantity(count),
  }));
  return {
    input: { txHash: field(row.tx_hash, txHashPattern), outputIndex: integer(row.tx_index) },
    output: { address, amount: [{ unit: "lovelace", quantity: quantity(row.value) }, ...amounts], plutusData: datum,
      dataHash: typeof row.datum_hash === "string" ? row.datum_hash : undefined, scriptHash: reference },
  };
}

/** The indexed hash and canonical CBOR bind the output values, datums and redeemers. */
function decodeTx(cbor: string, hash: string) {
  try {
    const transaction = cst.deserializeTx(cbor);
    if (transaction.getId() === hash) return transaction;
  } catch { /* Treat malformed provider payloads as unavailable. */ }
  throw chainUnavailable();
}

function transactionOutputs(tx: DecodedTx, hash: string): UTxO[] {
  return tx.body().outputs().map((item, outputIndex) => {
    const value = item.amount();
    const script = item.scriptRef();
    const datum = item.datum();
    const address = item.address();
    return {
      input: { txHash: hash, outputIndex },
      output: {
        address: address.asByron() ? address.toBase58() : address.toBech32(),
        amount: [{ unit: "lovelace", quantity: value.coin().toString() }, ...[...(value.multiasset() ?? [])].map(([unit, count]) => ({ unit, quantity: count.toString() }))],
        dataHash: datum?.asDataHash(), plutusData: datum?.asInlineData()?.toCbor(), scriptHash: script?.hash(), scriptRef: script?.toCbor(),
      },
    };
  });
}

function evaluationInput({ input, output }: UTxO) {
  const value: Record<string, Record<string, number>> = {};
  for (const { unit, quantity: count } of output.amount) {
    const number = integer(Number(count));
    if (unit === "lovelace") value.ada = { lovelace: number };
    else (value[unit.slice(0, 56)] ??= {})[unit.slice(56)] = number;
  }
  if (output.scriptRef || output.scriptHash) throw chainUnavailable();
  return { transaction: { id: input.txHash }, index: input.outputIndex, address: output.address, value,
    ...(output.plutusData ? { datum: output.plutusData } : output.dataHash ? { datumHash: output.dataHash } : {}) };
}

export class KoiosApiChain extends KoiosProvider implements ApiChain {
  private verified: boolean;
  private readonly cborByHash: Map<string, DecodedTx>;
  private readonly inFlight: Map<string, Promise<ChainTransaction | undefined>>;
  private readonly url: URL;
  private readonly token?: string;

  constructor(url: URL, token?: string) {
    if (!isKoiosPreprod(url)) throw chainUnavailable();
    // The pinned SDK interprets the one-argument network form as anonymous.
    if (token) super("preprod", token);
    else super("preprod");
    this.url = url;
    this.token = token;
    this.verified = false;
    this.cborByHash = new Map();
    this.inFlight = new Map();
  }

  private async request(path: string, body?: object, binary?: Uint8Array<ArrayBuffer>): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(new URL(path, this.url), {
        redirect: "error", signal: AbortSignal.timeout(8_000),
        headers: { Accept: "application/json", ...(this.token && { Authorization: `Bearer ${this.token}` }),
          ...(binary ? { "Content-Type": "application/cbor" } : body ? { "Content-Type": "application/json" } : {}) },
        method: binary || body ? "POST" : "GET", body: binary ?? (body ? JSON.stringify(body) : undefined),
      });
    } catch { throw chainUnavailable(); }
    if (!response.ok) {
      if (binary && response.status === 400) throw new ProviderError("Koios declined the submitted body.", { kind: "rejected", status: 400 });
      if (path === "ogmios" && response.status === 400 && body && "method" in body && body.method === "evaluateTransaction") {
        throw new ProviderError("Preprod evaluation rejected the transaction.", { kind: "invalidRequest", status: 400 });
      }
      throw chainUnavailable();
    }
    if (binary && response.status !== 202) throw chainUnavailable();
    try { return await response.json(); } catch { throw chainUnavailable(); }
  }

  async identifyNetwork(network: "preprod") {
    if (network !== "preprod") throw chainUnavailable();
    const [rest, ogmios] = await Promise.all([
      this.request("genesis"),
      this.request("ogmios", { jsonrpc: "2.0", method: "queryNetwork/genesisConfiguration", params: { era: "shelley" }, id: 1 }),
    ]);
    const genesis = rows(rest)[0];
    const relay = record(record(ogmios).result);
    if (String(genesis?.networkmagic) !== "1" || genesis.systemstart !== start || genesis.networkid !== "Testnet" ||
        relay.networkMagic !== 1 || relay.network !== "testnet" || Date.parse(String(relay.startTime)) !== start * 1000) throw chainUnavailable();
    this.verified = true;
    return { input: "preprod" as const, identity: `1:${start}` };
  }

  async tip() {
    const tip = rows(await this.request("tip"))[0];
    if (!tip) throw chainUnavailable();
    return { slot: integer(tip.abs_slot), blockHeight: integer(tip.block_height), epoch: integer(tip.epoch_no) };
  }

  async ready() {
    if (!this.verified) throw chainUnavailable();
    const tip = await this.tip();
    try {
      const [params, models] = await Promise.all([this.fetchProtocolParameters(tip.epoch), this.fetchCostModels(tip.epoch)]);
      if (!params.maxTxSize || models.length < 3 || models.some((model) => !model.length)) throw chainUnavailable();
    } catch { throw chainUnavailable(); }
    return { slot: tip.slot, blockHeight: tip.blockHeight };
  }

  override async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    const found: UTxO[] = [];
    const refs = new Set<string>();
    for (let offset = 0; offset < 1000; offset += 100) {
      const result = rows(await this.request(`address_utxos?limit=100&offset=${offset}`, { _addresses: [address], _extended: true }));
      const encoded = new Map<string, UTxO[]>();
      const missing = [...new Set(result.filter((row) => row.reference_script || (row.inline_datum && record(row.inline_datum).bytes == null))
        .map(({ tx_hash }) => field(tx_hash, txHashPattern)))];
      if (missing.length) {
        for (const row of rows(await this.request("tx_cbor", { _tx_hashes: missing }))) {
          const txHash = field(row.tx_hash, txHashPattern);
          if (!missing.includes(txHash) || encoded.has(txHash)) throw chainUnavailable();
          const tx = decodeTx(field(row.cbor, hex), txHash);
          if (!tx.isValid()) throw chainUnavailable();
          encoded.set(txHash, transactionOutputs(tx, txHash));
        }
        if (encoded.size !== missing.length) throw chainUnavailable();
      }
      for (const item of result) {
        const indexed = indexedOutput(item);
        const output = encoded.get(indexed.input.txHash)?.[indexed.input.outputIndex] ?? indexed;
        if ((item.inline_datum && !output.output.plutusData) || (item.reference_script && !output.output.scriptRef)) throw chainUnavailable();
        const ref = `${output.input.txHash}#${output.input.outputIndex}`;
        if (output.output.address !== address || refs.has(ref)) throw chainUnavailable();
        refs.add(ref);
        if (!asset || output.output.amount.some(({ unit }) => unit === asset)) found.push(output);
      }
      if (result.length < 100) return found;
    }
    throw chainUnavailable();
  }

  async addressHistory(address: string, fromBlock: number): Promise<string[]> {
    const result = rows(await this.request("address_txs?limit=251", { _addresses: [address], _after_block_height: fromBlock }));
    if (result.length > 250) throw lineageUnavailable();
    return [...new Set(result.map((row) => field(row.tx_hash, txHashPattern)))];
  }

  transaction(hash: string): Promise<ChainTransaction | undefined> {
    const key = field(hash, txHashPattern);
    const cached = this.inFlight.get(key);
    if (cached) return cached;
    const pending = this.queryTransaction(key).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, pending);
    return pending;
  }

  private async queryTransaction(hash: string): Promise<ChainTransaction | undefined> {
    const [info, raw] = await Promise.all([
      this.request("tx_info", { _tx_hashes: [hash], _inputs: true, _assets: true }),
      this.request("tx_cbor", { _tx_hashes: [hash] }),
    ]);
    const infos = rows(info);
    const cbors = rows(raw);
    if (!infos.length && !cbors.length) return undefined;
    if (infos.length !== 1 || cbors.length !== 1) throw chainUnavailable();
    const [meta] = infos;
    const [serialized] = cbors;
    if (meta.tx_hash !== hash || serialized.tx_hash !== hash || meta.block_hash !== serialized.block_hash ||
        meta.block_height !== serialized.block_height || meta.absolute_slot !== serialized.absolute_slot) throw chainUnavailable();
    const tx = decodeTx(field(serialized.cbor, hex), hash);
    const valid = tx.isValid();
    const inputs = valid ? rows(meta.inputs).map(indexedOutput) : [];
    if (valid) {
      const bodyInputs = tx.body().inputs().values();
      const refs = new Set(inputs.map(({ input }) => `${input.txHash}#${input.outputIndex}`));
      if (bodyInputs.length !== inputs.length || refs.size !== inputs.length ||
          bodyInputs.some((input) => !refs.has(`${input.transactionId()}#${input.index()}`))) throw chainUnavailable();
      this.cborByHash.set(hash, tx);
      if (this.cborByHash.size > 250) this.cborByHash.delete(this.cborByHash.keys().next().value!);
    }
    return { hash, blockHeight: integer(meta.block_height), slot: integer(meta.absolute_slot), confirmedAt: confirmationTime(meta.tx_timestamp), valid, inputs, outputs: valid ? transactionOutputs(tx, hash) : [] };
  }

  override async fetchUTxOs(hash: string, index?: number) {
    const found = (await this.transaction(hash))?.outputs ?? [];
    return index === undefined ? found : found.filter(({ input }) => input.outputIndex === index);
  }

  async spendRedeemer(hash: string, index: number, scriptHash: string) {
    if (!this.cborByHash.has(hash)) await this.transaction(hash);
    const tx = this.cborByHash.get(hash);
    if (!tx || !policyPattern.test(scriptHash)) return undefined;
    // The caller already identified the exact consumed UTxO at this script payment credential.
    const redeemers = tx.witnessSet().redeemers()?.values().filter((item) => item.tag() === cst.RedeemerTag.Spend && item.index() === BigInt(index));
    return redeemers?.length === 1 ? redeemers[0].data().hash() : undefined;
  }

  override async evaluateTx(tx: string, extra: UTxO[] = [], additionalTxs: string[] = []): ReturnType<IEvaluator["evaluateTx"]> {
    if (!this.verified) throw chainUnavailable();
    const supplemental = new Map<string, UTxO>();
    for (const input of [...extra, ...additionalTxs.flatMap((cbor) => {
      const hash = resolveTxHash(cbor);
      return transactionOutputs(decodeTx(cbor, hash), hash);
    })]) supplemental.set(`${input.input.txHash}#${input.input.outputIndex}`, input);
    const answer = record(await this.request("ogmios", { jsonrpc: "2.0", id: 1, method: "evaluateTransaction",
      params: { transaction: { cbor: tx }, additionalUtxo: [...supplemental.values()].map(evaluationInput) } }));
    if (answer.error) throw new ProviderError("Preprod evaluation rejected the transaction.", { kind: "invalidRequest" });
    const tags = { spend: "SPEND", mint: "MINT", certificate: "CERT", publish: "CERT", withdraw: "REWARD", reward: "REWARD", vote: "VOTE", propose: "PROPOSE" } as const;
    return rows(answer.result).map((row) => {
      const validator = record(row.validator);
      const purpose = validator.purpose;
      if (typeof purpose !== "string" || !Object.hasOwn(tags, purpose)) throw chainUnavailable();
      const budget = record(row.budget);
      return { index: integer(validator.index), tag: tags[purpose as keyof typeof tags], budget: { mem: integer(budget.memory), steps: integer(budget.cpu) } };
    });
  }

  override async submitTx(tx: string) {
    if (!this.verified || !hex.test(tx)) throw chainUnavailable();
    const hash = resolveTxHash(tx);
    const decoded = decodeTx(tx, hash);
    if (!decoded.isValid() || !decoded.witnessSet().vkeys()?.size()) throw chainUnavailable();
    const answer = await this.request("submittx", undefined, Buffer.from(tx, "hex"));
    if (answer !== hash) throw chainUnavailable();
    return answer;
  }
}
