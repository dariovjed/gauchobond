import { afterEach, describe, expect, it, vi } from "vitest";
import { readProviderConfig } from "./api/config.js";
import { KoiosApiChain, KOIOS_PREPROD } from "./api/koios.js";

const restGenesis = [{ networkmagic: "1", networkid: "Testnet", systemstart: 1654041600 }];
const relayGenesis = { result: { networkMagic: 1, network: "testnet", startTime: "2022-06-01T00:00:00Z" } };
const hash = "a".repeat(64);
const address = "addr_test1fixture";
const adapter = () => new KoiosApiChain(new URL(KOIOS_PREPROD));

afterEach(() => vi.unstubAllGlobals());

describe("Koios Preprod lifecycle provider", () => {
  it("routes only explicit Preprod to the official Preprod endpoint and prevents demo mode there", () => {
    expect(readProviderConfig({ GAUCHOBOND_NETWORK: "preprod" })).toMatchObject({ network: "preprod", provider: "koios" });
    expect(() => readProviderConfig({ GAUCHOBOND_NETWORK: "mainnet" })).toThrow("GAUCHOBOND_NETWORK");
    expect(() => readProviderConfig({ GAUCHOBOND_NETWORK: "preprod", INDEXER_URL: "https://api.koios.rest/api/v1/" })).toThrow();
    expect(() => readProviderConfig({ GAUCHOBOND_NETWORK: "preprod", INDEXER_URL: "http://preprod.koios.rest/api/v1/" })).toThrow();
    expect(() => readProviderConfig({ GAUCHOBOND_NETWORK: "preprod", GAUCHOBOND_LOCAL_DEMO: "1" })).toThrow();
    expect(() => readProviderConfig({ GAUCHOBOND_NETWORK: "local", GAUCHOBOND_PROVIDER: "koios" })).toThrow();
  });

  it("requires both REST and relay genesis to identify Preprod before evaluating or relaying", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(restGenesis))
      .mockResolvedValueOnce(Response.json({ result: { ...relayGenesis.result, networkMagic: 2 } }));
    vi.stubGlobal("fetch", fetch);
    const chain = adapter();
    await expect(chain.identifyNetwork("preprod")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    await expect(chain.evaluateTx("80")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    await expect(chain.submitTx("80")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("verifies both network identities and rejects incomplete transaction evidence", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(restGenesis)).mockResolvedValueOnce(Response.json(relayGenesis))
      .mockResolvedValueOnce(Response.json([{ tx_hash: hash }])).mockResolvedValueOnce(Response.json([]));
    vi.stubGlobal("fetch", fetch);
    const chain = adapter();
    await expect(chain.identifyNetwork("preprod")).resolves.toEqual({ input: "preprod", identity: "1:1654041600" });
    await expect(chain.transaction(hash)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("preserves exact UTxO quantities and sanitizes failed reads", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json([{ tx_hash: hash, tx_index: 0, address, value: "9007199254740993", asset_list: [], inline_datum: null }]))
      .mockResolvedValueOnce(new Response("private fixture error", { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    const chain = adapter();
    const [output] = await chain.fetchAddressUTxOs(address);
    expect(output.output.amount[0].quantity).toBe("9007199254740993");
    await expect(chain.fetchAddressUTxOs(address)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", message: "The blockchain provider could not verify the request. Retry shortly." });
  });

  it("filters historical lookup by block and fails closed at the lineage bound", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json([{ tx_hash: hash }]))
      .mockResolvedValueOnce(Response.json(Array.from({ length: 251 }, () => ({ tx_hash: hash }))));
    vi.stubGlobal("fetch", fetch);
    const chain = adapter();
    await expect(chain.addressHistory(address, 100)).resolves.toEqual([hash]);
    expect(JSON.parse(fetch.mock.calls[0][1].body)._after_block_height).toBe(100);
    await expect(chain.addressHistory(address, 100)).rejects.toMatchObject({ code: "LINEAGE_UNAVAILABLE" });
  });

  it("carries exact inline datum through evaluation and maps Ogmios execution budgets", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(restGenesis)).mockResolvedValueOnce(Response.json(relayGenesis))
      .mockResolvedValueOnce(Response.json({ result: [{ validator: { purpose: "spend", index: 0 }, budget: { memory: 42, cpu: 99 } }] }));
    vi.stubGlobal("fetch", fetch);
    const chain = adapter();
    await chain.identifyNetwork("preprod");
    const supplemental = { input: { txHash: hash, outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: "4000000" }], plutusData: "d87980" } };
    await expect(chain.evaluateTx("a0", [supplemental])).resolves.toEqual([{ tag: "SPEND", index: 0, budget: { mem: 42, steps: 99 } }]);
    expect(JSON.parse(fetch.mock.calls[2][1].body).params.additionalUtxo).toMatchObject([{ datum: "d87980", value: { ada: { lovelace: 4000000 } } }]);
  });
});
