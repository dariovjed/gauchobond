import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YaciApiChain } from "./api/chain.js";
import { readApiConfig } from "./api/config.js";
import { chainUnavailable, parseRef } from "./api/contracts.js";
import { FundingReferences } from "./api/deposits.js";
import { createApi } from "./api/http.js";

const policyId = "a".repeat(56);
const hash = "1".repeat(64);
const origin = `${hash}#0`;
const funding = { renter: "addr_test1fixture01", provider: "addr_test1fixture02", quantity: "9007199254740993" };
const environment = { INDEXER_URL: "http://127.0.0.1:8080/api/v1", GAUCHOBOND_ASSET_POLICY: policyId, GAUCHOBOND_ASSET_NAME: "" };

function setup() {
  const service = {
    network: "local" as const, asset: { policyId, assetName: "" },
    ready: vi.fn().mockResolvedValue({ slot: 42, blockHeight: 9 }),
    lookup: vi.fn().mockResolvedValue({ id: origin }), fund: vi.fn().mockResolvedValue({ bodyHash: hash }),
    transition: vi.fn().mockResolvedValue({ bodyHash: hash }), submit: vi.fn().mockResolvedValue({ hash }),
    status: vi.fn().mockResolvedValue({ hash, status: "unconfirmed" }), preparation: vi.fn().mockReturnValue({ bodyHash: hash }),
    authorization: vi.fn().mockResolvedValue({ signedKeys: [], phase: "collecting" }), balance: vi.fn().mockResolvedValue({ quantity: "0" }),
    discover: vi.fn().mockResolvedValue({ deposits: [], nextPage: null }), close: vi.fn(),
  };
  return { api: createApi(service), service };
}

describe("API configuration and references", () => {
  it("pages registered origins without crossing network or asset namespaces in the same database", () => {
    const temp = mkdtempSync(join(tmpdir(), "gauchobond-discovery-"));
    const path = join(temp, "origins.sqlite");
    const local = new FundingReferences(path, "42:genesis:asset-a");
    const preprod = new FundingReferences(path, "1:genesis:asset-a");
    const otherAsset = new FundingReferences(path, "42:genesis:asset-b");
    try {
      const ids = ["1", "2", "3", "4", "5", "6"].map(value => `${value.repeat(64)}#0`);
      ids.forEach(id => local.register(id, 500));
      expect(local.recent(1)).toEqual({ ids: ids.slice(2).reverse(), nextPage: 2 });
      expect(local.recent(2)).toEqual({ ids: ids.slice(0, 2).reverse(), nextPage: null });
      expect(local.recent(3)).toEqual({ ids: [], nextPage: null });
      expect(preprod.recent(1)).toEqual({ ids: [], nextPage: null });
      expect(otherAsset.recent(1)).toEqual({ ids: [], nextPage: null });
      expect(() => local.recent(251)).toThrow("from 1 to 250");
    } finally {
      local.close(); preprod.close(); otherAsset.close(); rmSync(temp, { recursive: true, force: true });
    }
  });
  it("keeps decimal amounts and hash-index references as distinct wire types", () => {
    expect(parseRef(`${hash}#4294967295`)).toEqual({ txHash: hash, outputIndex: 4294967295 });
    for (const ref of [`${hash}#4294967296`, `${hash}#01`, `${hash}#-1`, `${hash}/0`, "x#0"]) {
      expect(() => parseRef(ref)).toThrow("hash#index");
    }
  });

  it("defaults to a loopback listener and validates chain and asset configuration", () => {
    const config = readApiConfig(environment);
    expect(config).toMatchObject({ host: "127.0.0.1", port: 3000, network: "local", asset: { policyId, assetName: "" } });
    expect(config.indexerUrl.pathname).toBe("/api/v1/");
    expect(readApiConfig({ ...environment, INDEXER_URL: "https://preprod.koios.rest/api/v1", GAUCHOBOND_NETWORK: "preprod" }).network).toBe("preprod");
    expect(() => readApiConfig({ ...environment, GAUCHOBOND_NETWORK: "mainnet" })).toThrow("GAUCHOBOND_NETWORK");
    expect(() => readApiConfig({ ...environment, GAUCHOBOND_ASSET_NAME: "xyz" })).toThrow("GAUCHOBOND_ASSET_NAME");
    expect(() => readApiConfig({ ...environment, GAUCHOBOND_ASSET_POLICY: "ff" })).toThrow("GAUCHOBOND_ASSET_POLICY");
    expect(() => readApiConfig({ ...environment, INDEXER_URL: "file:///test" })).toThrow("INDEXER_URL");
  });

  it("stores funding references idempotently by namespace", () => {
    const store = new FundingReferences(":memory:", "local:1");
    try {
      expect(store.expiry(origin)).toBeUndefined();
      store.register(origin, 500);
      store.register(origin, 600);
      expect(store.expiry(origin)).toBe(500);
    } finally { store.close(); }
  });

  it("distinguishes absent transactions and a provider outage without exposing provider details", async () => {
    const chain = new YaciApiChain(new URL("http://127.0.0.1:8080/api/v1/"));
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
      expect(await chain.transaction(hash)).toBeUndefined();
      fetch.mockResolvedValueOnce(new Response("internal upstream response", { status: 502 }));
      await expect(chain.transaction(hash)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", status: 503 });
      fetch.mockResolvedValueOnce(Response.json({ network_magic: 42, system_start: 8, epoch_length: 600, slot_length: 1 }));
      await expect(chain.identifyNetwork("preprod")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
      fetch.mockResolvedValueOnce(Response.json([{ tx_hash: hash, output_index: 0, address: "fixture", amount: [{ unit: "lovelace", quantity: 9007199254740992 }] }]));
      await expect(chain.fetchAddressUTxOs("fixture")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
      fetch.mockResolvedValueOnce(Response.json({ hash, invalid: false, slot: 1, block_height: 1, inputs: [], outputs: [
        { tx_hash: "2".repeat(64), output_index: 0, address: "fixture", amount: [{ unit: "lovelace", quantity: "4000000" }] },
      ] }));
      await expect(chain.transaction(hash)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    } finally { fetch.mockRestore(); }
  });
});

describe("HTTP request validation", () => {
  it("exposes liveness, readiness and OpenAPI with a structured outage error", async () => {
    const { api, service } = setup();
    try {
      expect((await api.inject("/health")).json()).toEqual({ status: "ok" });
      expect((await api.inject("/ready")).json()).toMatchObject({ network: "local", slot: 42, status: "ready" });
      service.ready.mockRejectedValueOnce(chainUnavailable());
      const unavailable = await api.inject("/ready");
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json()).toMatchObject({ error: { code: "PROVIDER_UNAVAILABLE", requestId: expect.any(String) } });
      expect((await api.inject("/openapi.json")).json()).toMatchObject({ openapi: "3.1.0", paths: {
        "/v1/deposits/{id}/refund/prepare": { post: expect.any(Object) },
        "/v1/transactions/submit": { post: expect.any(Object) },
      } });
    } finally { await api.close(); }
    expect(service.close).toHaveBeenCalledOnce();
  });

  it("passes quantity as a decimal string and rejects type coercion, unknown fields and malformed data", async () => {
    const { api, service } = setup();
    try {
      const send = (payload: unknown) => api.inject({ method: "POST", url: "/v1/deposits/prepare", payload: payload as object });
      expect((await send(funding)).statusCode).toBe(200);
      expect(service.fund).toHaveBeenCalledWith(funding);
      for (const invalid of [{ ...funding, quantity: 10 }, { ...funding, quantity: "1.0" }, { ...funding, quantity: "0" }, { ...funding, unsupported: "value" }]) {
        const response = await send(invalid);
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ error: { code: "INVALID_REQUEST" } });
      }
      expect((await api.inject({ method: "POST", url: "/v1/deposits/prepare", headers: { "content-type": "application/json" }, payload: "{" })).statusCode).toBe(400);
      expect((await api.inject({ method: "POST", url: "/v1/deposits/prepare", headers: { "content-type": "text/plain" }, payload: "{}" })).statusCode).toBe(415);
      expect((await send({ ...funding, quantity: "1".repeat(65_536) })).statusCode).toBe(413);
      expect(service.fund).toHaveBeenCalledTimes(1);
    } finally { await api.close(); }
  });

  it("requires canonical deposit, current output and body references at the service boundary", async () => {
    const { api, service } = setup();
    try {
      const path = `/v1/deposits/${encodeURIComponent(origin)}`;
      expect((await api.inject(path)).statusCode).toBe(200);
      expect(service.lookup).toHaveBeenCalledWith(origin);
      expect((await api.inject(`/v1/deposits/${hash}`)).statusCode).toBe(400);
      expect((await api.inject(`/v1/transactions/${hash}/preparation`)).json()).toEqual({ bodyHash: hash });
      expect((await api.inject({ method: "POST", url: `${path}/return/prepare`, payload: { payer: funding.provider, currentRef: origin } })).statusCode).toBe(200);
      expect(service.transition).toHaveBeenCalledWith(origin, "return", { payer: funding.provider, currentRef: origin });
      expect((await api.inject({ method: "POST", url: `${path}/dispute/prepare`, payload: { payer: funding.renter, currentRef: "wrong" } })).statusCode).toBe(400);
      expect((await api.inject({ method: "POST", url: "/v1/transactions/submit", payload: { bodyHash: hash, witnessSets: ["xyz"] } })).statusCode).toBe(400);
      expect(service.submit).not.toHaveBeenCalled();
      expect(service.transition).toHaveBeenCalledTimes(1);
    } finally { await api.close(); }
  });
});
