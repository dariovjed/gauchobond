// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { createClient, type Client, type DepositView, type Preparation } from "./api";
import { assetDisplay, confirmationText, eligibleActions, formatAmount, parseAmount, secondsRemaining, validateWitness } from "./model";
import { connectWallet, discoverWallets } from "./wallet";

const bodyHash = "1".repeat(64);
const keyHash = "a".repeat(56);
const asset = { policyId: "a".repeat(56), assetName: "4445562d5745422d4d4f434b2d555344" };
const terms = { renter: "renter", provider: "provider", asset, quantity: "12500000", reserveLovelace: "4000000" };
const draft: Preparation = {
  operation: "refund", network: "local", depositId: `${bodyHash}#0`, currentRef: `${bodyHash}#0`, expectedOutputRef: `${bodyHash}#1`,
  bodyHash, unsignedCbor: "a1", terms, requiredSigners: [{ keyHash, roles: ["guard"] }], payer: "renter", feeLovelace: "250000",
  payerInputs: [], collateral: null, validity: { invalidBefore: null, invalidHereafter: 25 }, expiresAt: new Date(50_000).toISOString(), deadline: 50_000,
};
const client = (override: Partial<Client> = {}) => ({ ...createClient("/api"),
  ready: async () => ({ status: "ready" as const, network: "local" as const, asset, slot: 10, blockHeight: 1 }), ...override,
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("financial and lifecycle presentation", () => {
  it("parses and displays exact base units without converting them through Number", () => {
    expect(parseAmount("9007199254.740993", 6)).toBe("9007199254740993");
    expect(formatAmount("9007199254740993", 6)).toBe("9,007,199,254.740993");
    expect(formatAmount("4000000", 6)).toBe("4");
    expect(() => parseAmount("0.0000001", 6)).toThrow("decimal places");
    expect(() => parseAmount("18446744073709551616", 0)).toThrow("supported native asset range");
  });

  it("labels the demo asset as a test asset and leaves unknown decimals in base units", () => {
    expect(assetDisplay({ network: "local", asset })).toEqual({ symbol: "Test USD", decimals: 6 });
    expect(assetDisplay({ network: "preprod", asset })).toEqual({ symbol: "test units", decimals: 0 });
  });

  it("derives actions from the verified state and exact participant address", () => {
    const deposit: DepositView = { id: draft.depositId, currentRef: draft.currentRef, state: "funded", settlementRef: null, terms, history: [] };
    const renter = { name: "Renter", address: terms.renter, keyHash };
    const provider = { name: "Provider", address: terms.provider, keyHash: "b".repeat(56) };
    expect(eligibleActions(deposit, renter)).toEqual(["dispute"]);
    expect(eligibleActions(deposit, provider)).toEqual(["return", "dispute"]);
    expect(eligibleActions({ ...deposit, state: "returned" }, renter)).toEqual(["refund", "dispute"]);
    expect(eligibleActions({ ...deposit, state: "disputed" }, provider)).toEqual(["resolve"]);
    expect(eligibleActions({ ...deposit, state: "settled", currentRef: null }, provider)).toEqual([]);
    expect(eligibleActions(deposit, { ...renter, address: "outsider" })).toEqual([]);
  });

  it("distinguishes signature collection, expiry and chain confirmation", () => {
    const witness = { bodyHash, keyHash, witnessSet: "a0" };
    expect(validateWitness(draft, witness)).toEqual(witness);
    expect(() => validateWitness(draft, { ...witness, bodyHash: "2".repeat(64) })).toThrow("exact transaction body");
    expect(() => validateWitness(draft, { ...witness, keyHash: "b".repeat(56) })).toThrow("required signer");
    expect(secondsRemaining(draft, 48_100)).toBe(2);
    expect(secondsRemaining(draft, 50_000)).toBe(0);
    expect(secondsRemaining(draft, 1, { status: "ready", network: "local", asset, slot: 25, blockHeight: 3 })).toBe(0);
    expect(confirmationText({ hash: bodyHash, status: "submitted", slot: null, blockHeight: null })).toContain("awaiting");
    expect(confirmationText({ hash: bodyHash, status: "confirmed", slot: 10, blockHeight: 1 })).toBe("Confirmed on chain");
  });
});

describe("typed API and CIP-30", () => {
  it("anchors preparation TTL to server time and monotonic elapsed time", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    const wall = vi.spyOn(Date, "now").mockReturnValue(500_000);
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(draft, { headers: { "X-GauchoBond-Server-Time": "20000" } }))
      .mockResolvedValueOnce(Response.json(draft));
    vi.stubGlobal("fetch", fetch);
    try {
      const api = createClient("/api");
      const prepared = await api.preparation(bodyHash);
      expect(secondsRemaining(prepared, performance.now())).toBe(30);
      wall.mockReturnValue(100);
      expect(secondsRemaining(prepared, 30_001)).toBe(1);
      expect(secondsRemaining(prepared, 31_000)).toBe(0);
      expect(secondsRemaining(await api.preparation(bodyHash), 1000)).toBeNull();
    } finally { clock.mockRestore(); wall.mockRestore(); }
  });
  it("encodes a funding reference and exposes structured errors", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "LINEAGE_UNAVAILABLE", message: "History unavailable" } }), { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    await expect(createClient("http://127.0.0.1:3000").deposit(`${bodyHash}#0`)).rejects.toMatchObject({ code: "LINEAGE_UNAVAILABLE", message: "History unavailable" });
    expect(fetch.mock.calls[0][0]).toContain(`${bodyHash}%230`);
  });

  it("handles network mismatch, account changes and wallet refusal", async () => {
    const signTx = vi.fn().mockResolvedValue("a0");
    const network = vi.fn().mockResolvedValue(0);
    const change = vi.fn().mockResolvedValue(`60${keyHash}`);
    const extension = { name: "Test CIP-30", enable: async () => ({ getNetworkId: network, getChangeAddress: change, signTx }) };
    expect(discoverWallets({ ignored: {}, wallet: extension })).toEqual([["wallet", extension]]);
    const signer = await connectWallet(extension);
    expect(signer.address).toMatch(/^addr_test1/);
    expect(await signer.sign(draft)).toBe("a0");
    expect(signTx).toHaveBeenCalledWith(draft.unsignedCbor, true);
    signTx.mockRejectedValueOnce(new Error("private wallet detail"));
    await expect(signer.sign(draft)).rejects.toThrow("declined signing");
    change.mockResolvedValueOnce(`60${"b".repeat(56)}`);
    await expect(signer.sign(draft)).rejects.toThrow("account changed");
    network.mockResolvedValueOnce(1);
    await expect(signer.sign(draft)).rejects.toThrow("Switch the wallet");
  });
});

describe("workspace components", () => {
  it("shows loading, recovery, and an honest empty state", async () => {
    const ready = vi.fn().mockRejectedValueOnce(new Error("Provider unavailable")).mockResolvedValue({ status: "ready", network: "local", asset, slot: 12, blockHeight: 2 });
    render(<App client={client({ ready })} />);
    expect(screen.getByText("Connecting to the escrow API…")).toBeTruthy();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retry connection" }));
    await screen.findAllByText("Local Devnet");
    expect(screen.getByText("No deposits yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(within(screen.getByRole("dialog")).getByText(/No CIP-30 wallet/)).toBeTruthy();
  });

  it("does not initialize demo identities on Preprod", async () => {
    const participants = vi.fn();
    render(<App client={client({ ready: async () => ({ status: "ready", network: "preprod", asset, slot: 1, blockHeight: 1 }) })}
      demo={{ participants, fund: vi.fn(), prepare: vi.fn(), sign: vi.fn() }} />);
    await screen.findByText("Demo signing requires the local devnet.");
    expect(participants).not.toHaveBeenCalled();
    expect(screen.queryByText("LOCAL DEMO")).toBeNull();
  });
});
