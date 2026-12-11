import { customNetwork, YaciProvider, type IEvaluator, type IFetcher, type ISubmitter, type NetworkInput, type UTxO } from "@meshsdk/core";
import { chainUnavailable, hashPattern, lineageUnavailable, type ApiNetwork } from "./contracts.js";

export type ChainTransaction = {
  hash: string;
  slot: number;
  blockHeight: number;
  confirmedAt?: string;
  valid: boolean;
  inputs: UTxO[];
  outputs: UTxO[];
};

export type ApiChain = IFetcher & IEvaluator & ISubmitter & {
  tip(): Promise<{ slot: number; blockHeight: number }>;
  transaction(hash: string): Promise<ChainTransaction | undefined>;
  addressHistory(address: string, fromBlock: number): Promise<string[]>;
  spendRedeemer(hash: string, index: number, scriptHash: string): Promise<string | undefined>;
  ready(): Promise<{ slot: number; blockHeight: number }>;
};

const hash = new RegExp(hashPattern);
export function confirmationTime(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 8_640_000_000_000
    ? new Date(value * 1000).toISOString() : undefined;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw chainUnavailable();
  return value;
}

function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isRecord)) throw chainUnavailable();
  return value;
}

function readOutput(row: Record<string, unknown>): UTxO {
  const { tx_hash, output_index, address, amount, inline_datum, reference_script_hash } = row;
  if (typeof tx_hash !== "string" || !hash.test(tx_hash) || typeof address !== "string") throw chainUnavailable();
  return {
    input: { txHash: tx_hash, outputIndex: integer(output_index) },
    output: {
      address,
      amount: rows(amount).map(({ unit, quantity }) => {
        // Yaci's compatible API gives decimal strings. Refuse unsafe JSON numbers.
        const exact = typeof quantity === "number" ? String(integer(quantity)) : quantity;
        if (typeof unit !== "string" || typeof exact !== "string" || !/^\d+$/.test(exact)) throw chainUnavailable();
        return { unit, quantity: exact };
      }),
      plutusData: typeof inline_datum === "string" ? inline_datum : undefined,
      scriptHash: typeof reference_script_hash === "string" ? reference_script_hash : undefined,
    },
  };
}

/** Mesh handles evaluation and submission. Strict index reads distinguish 404s from outages. */
export class YaciApiChain extends YaciProvider implements ApiChain {
  private readonly blockTimes = new Map<string, Promise<string | undefined>>();

  constructor(private readonly baseUrl: URL) {
    super(baseUrl.toString());
  }

  private async read(path: string, optional = false): Promise<unknown> {
    try {
      const response = await fetch(new URL(path, this.baseUrl), { signal: AbortSignal.timeout(5_000), redirect: "error" });
      if (optional && response.status === 404) return undefined;
      if (response.ok) return await response.json();
    } catch {
      // Provider URLs, error payloads, and headers stay out of API errors and logs.
    }
    throw chainUnavailable();
  }

  async identifyNetwork(name: ApiNetwork): Promise<{ input: NetworkInput; identity: string }> {
    const data = await this.read("genesis");
    if (!isRecord(data)) throw chainUnavailable();
    const magic = name === "local" ? 42 : 1;
    if (data.network_magic !== magic) throw chainUnavailable();
    const genesis = integer(data.system_start);
    const epochLength = integer(data.epoch_length);
    const slotLength = data.slot_length;
    if (epochLength === 0 || typeof slotLength !== "number" || !Number.isSafeInteger(slotLength * 1000) || slotLength <= 0) {
      throw chainUnavailable();
    }
    return {
      input: name === "preprod" ? "preprod" : customNetwork({ name, magic, systemStart: genesis * 1000, slotLengthMs: slotLength * 1000, epochLength }),
      identity: `${magic}:${genesis}`,
    };
  }

  async tip() {
    const data = await this.read("blocks/latest");
    if (!isRecord(data)) throw chainUnavailable();
    return { slot: integer(data.slot), blockHeight: integer(data.height) };
  }

  async ready() {
    const [tip, parameters] = await Promise.all([this.tip(), this.read("epochs/latest/parameters")]);
    if (!isRecord(parameters) || !Number.isSafeInteger(parameters.max_tx_size)) throw chainUnavailable();
    return tip;
  }

  async transaction(txHash: string): Promise<ChainTransaction | undefined> {
    const data = await this.read(`txs/${txHash}`, true);
    if (data === undefined) return undefined;
    if (!isRecord(data) || data.hash !== txHash || typeof data.invalid !== "boolean") throw chainUnavailable();
    const outputs = rows(data.outputs).map(readOutput);
    if (outputs.some(({ input }) => input.txHash !== txHash) ||
        new Set(outputs.map(({ input }) => input.outputIndex)).size !== outputs.length) throw chainUnavailable();
    const slot = integer(data.slot);
    const blockHeight = integer(data.block_height);
    return {
      hash: txHash,
      slot,
      blockHeight,
      confirmedAt: data.invalid ? undefined : await this.blockTime(blockHeight, slot),
      valid: !data.invalid,
      inputs: rows(data.inputs).map(readOutput),
      outputs,
    };
  }

  private blockTime(height: number, slot: number) {
    const key = `${height}:${slot}`;
    const cached = this.blockTimes.get(key);
    if (cached) return cached;
    const result = this.read(`blocks/${height}`, true).then((data) =>
      isRecord(data) && data.height === height && data.slot === slot ? confirmationTime(data.time) : undefined,
    ).catch(() => undefined).then((time) => {
      if (!time) this.blockTimes.delete(key);
      return time;
    });
    this.blockTimes.set(key, result);
    if (this.blockTimes.size > 256) this.blockTimes.delete(this.blockTimes.keys().next().value!);
    return result;
  }

  override async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    const path = `addresses/${encodeURIComponent(address)}/utxos${asset ? `/${encodeURIComponent(asset)}` : ""}`;
    const outputs = new Map<string, UTxO>();
    for (let page = 1; page <= 10; page++) {
      const data = await this.read(`${path}?page=${page}&count=100`, true);
      if (data === undefined) return [...outputs.values()];
      const items = rows(data).map(readOutput);
      for (const item of items) {
        if (item.output.address !== address) throw chainUnavailable();
        outputs.set(`${item.input.txHash}#${item.input.outputIndex}`, item);
      }
      if (items.length < 100) return [...outputs.values()];
    }
    throw chainUnavailable();
  }

  async addressHistory(address: string, fromBlock: number): Promise<string[]> {
    const found = new Set<string>();
    for (let page = 1; page <= 5; page++) {
      const data = await this.read(`addresses/${encodeURIComponent(address)}/transactions?page=${page}&count=50&order=desc`, true);
      if (data === undefined) return [...found];
      const items = rows(data);
      for (const row of items) {
        if (integer(row.block_height) < fromBlock) return [...found];
        if (typeof row.tx_hash !== "string" || !hash.test(row.tx_hash)) throw chainUnavailable();
        found.add(row.tx_hash);
      }
      if (items.length < 50) return [...found];
    }
    throw lineageUnavailable();
  }

  async spendRedeemer(txHash: string, index: number, scriptHash: string) {
    const data = rows(await this.read(`txs/${txHash}/redeemers`));
    const matches = data.filter((row) => row.purpose === "spend" && row.tx_index === index && row.script_hash === scriptHash);
    const action = matches[0]?.redeemer_data_hash;
    return matches.length === 1 && typeof action === "string" && hash.test(action) ? action : undefined;
  }
}
