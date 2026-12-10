import assert from "node:assert/strict";
import {
  deserializeAddress, deserializeDatum, guard, mConStr, MeshWallet, mint, output,
  resolveNativeScriptHash, spend, stringToHex, TxBuilder, YaciProvider,
  type BuiltTx, type NativeScript, type NetworkInput,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./contract.js";
import { DEFAULT_ESCROW_RESERVE, EscrowTransactions, type DepositTerms, type EscrowRef } from "./escrow.js";
import { resolveNetwork, waitForTx } from "./node.js";

const indexerUrl = process.env.INDEXER_URL;
const adminUrl = process.env.YACI_ADMIN_URL;
const canRun = Boolean(indexerUrl && adminUrl && hasBundledBlueprint());
if (process.env.CARDANO_INIT_REQUIRE_DEVNET && !canRun) {
  throw new Error("The escrow integration suite requires the local Yaci endpoints and the compiled blueprint");
}

// This asset is issued solely by a disposable local wallet.
const mockName = stringToHex("DEV-MOCK-USD");

async function fundedWallet(provider: YaciProvider) {
  const mnemonic = MeshWallet.brew();
  const words = Array.isArray(mnemonic) ? mnemonic : mnemonic.trim().split(/\s+/);
  const wallet = new MeshWallet({
    networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const amount of ["10", "100", "100"]) await provider.addressTopup(address, amount);
  return { wallet, address };
}

function partRef(tx: BuiltTx, label: string): EscrowRef {
  const match = tx.outputs.find((entry) => entry.label === label);
  assert(match, `Missing transaction output labeled ${label}`);
  return { txHash: tx.txHash, outputIndex: match.outputIndex };
}

async function submit(provider: YaciProvider, tx: BuiltTx, signers: MeshWallet[], label: string, address?: string) {
  await tx.sign({ signers, partial: false });
  await tx.submit();
  await waitForTx(provider, tx.txHash, address, 45_000);
  console.info(`DEV001 ${label} ${tx.txHash}`);
}

function quantity(utxo: { output: { amount: { unit: string; quantity: string }[] } }, unit: string): bigint {
  return BigInt(utxo.output.amount.find((asset) => asset.unit === unit)?.quantity ?? "0");
}

(canRun ? describe : describe.skip)("GauchoBond escrow on local Yaci", () => {
  let provider: YaciProvider;
  let network: NetworkInput;
  let escrow: EscrowTransactions;
  let renter: Awaited<ReturnType<typeof fundedWallet>>;
  let rentalProvider: Awaited<ReturnType<typeof fundedWallet>>;
  let policyId: string;
  let assetUnit: string;

  beforeAll(async () => {
    assert(indexerUrl && adminUrl);
    provider = new YaciProvider(indexerUrl, adminUrl);
    renter = await fundedWallet(provider);
    rentalProvider = await fundedWallet(provider);
    network = await resolveNetwork({
      network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [],
    }, provider);
    const nativePolicy: NativeScript = { type: "sig", keyHash: deserializeAddress(renter.address).pubKeyHash };
    policyId = resolveNativeScriptHash(nativePolicy);
    assetUnit = policyId + mockName;
    const tx = await new TxBuilder({ network, provider }).build([
      mint.native({ script: nativePolicy, assets: { [mockName]: 50_000_000n } }),
      guard.pubKey({ address: renter.address }),
      output({ address: renter.address, value: { lovelace: 3_000_000n, [assetUnit]: 50_000_000n } }),
    ], { payer: renter.address });
    await submit(provider, tx, [renter.wallet], "MOCK_MINT", renter.address);
    escrow = new EscrowTransactions(provider, network);
    console.info(`DEV001 MOCK_UNIT ${assetUnit}`);
    console.info(`DEV001 ESCROW_ADDRESS ${escrow.address}`);
  }, 120_000);

  function terms(quantity: bigint): DepositTerms {
    return { renter: renter.address, provider: rentalProvider.address, policyId, assetName: mockName, quantity };
  }

  async function deposit(amount: bigint, label: string) {
    const funded = await escrow.buildUnsigned(escrow.fundingParts(terms(amount)), renter.address);
    await submit(provider, funded, [renter.wallet], label, escrow.address);
    const ref = partRef(funded, "escrow");
    expect(await escrow.getDeposit(ref)).toMatchObject({
      ...terms(amount), ref, state: "funded", reserveLovelace: DEFAULT_ESCROW_RESERVE,
    });
    return ref;
  }

  async function currentInput(ref: EscrowRef) {
    const input = (await provider.fetchAddressUTxOs(escrow.address)).find(
      (item) => item.input.txHash === ref.txHash && item.input.outputIndex === ref.outputIndex,
    );
    assert(input, "Expected an unspent escrow output");
    return input;
  }

  async function rejectDuringEvaluation(ref: EscrowRef, code: number, amount: bigint, label: string) {
    // Build through the ledger-facing evaluator with only the renter declared
    // as a signer, bypassing the production builder's two-party guard.
    const input = await currentInput(ref);
    await expect(new TxBuilder({ network, provider }).build([
      spend.plutus({ utxo: input, script: escrow.script, redeemer: { data: mConStr(code, []) } }),
      guard.pubKey({ address: renter.address }),
      output({
        address: renter.address,
        value: { lovelace: DEFAULT_ESCROW_RESERVE, [assetUnit]: amount },
        datum: { type: "inline", data: mConStr(0, [ref.txHash, ref.outputIndex]) },
      }),
    ], { payer: renter.address })).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
    console.info(`DEV001 VALIDATOR_REJECTION ${label}`);
  }

  async function assertPayout(tx: BuiltTx, from: EscrowRef, amount: bigint) {
    const expected = partRef(tx, "refund");
    const payout = (await provider.fetchUTxOs(tx.txHash)).find(
      (item) => item.input.outputIndex === expected.outputIndex,
    );
    assert(payout, "Renter payout was not indexed");
    expect(payout.output.address).toBe(renter.address);
    expect(quantity(payout, assetUnit)).toBe(amount);
    expect(quantity(payout, "lovelace")).toBe(DEFAULT_ESCROW_RESERVE);
    assert(payout.output.plutusData);
    expect(deserializeDatum(payout.output.plutusData)).toEqual({
      constructor: 0n, fields: [{ bytes: from.txHash }, { int: BigInt(from.outputIndex) }],
    });
    expect(await escrow.getDeposit(from)).toBeUndefined();
    console.info(`DEV001 PAYOUT ${tx.txHash}#${expected.outputIndex} ${amount} mock units ${DEFAULT_ESCROW_RESERVE} lovelace`);
  }

  it("confirms return, enforces both signatures, and refunds the exact value once", async () => {
    const amount = 12_500_000n;
    const funded = await deposit(amount, "REFUND_FUND");
    const independentAmount = 2_000_000n;
    const independent = await deposit(independentAmount, "INDEPENDENT_FUND");
    await expect(escrow.transitionParts(funded, { action: "refund" })).rejects.toThrow("requires a confirmed return");
    console.info("DEV001 BUILDER_REJECTION refund-before-return");

    const returnParts = await escrow.transitionParts(funded, { action: "confirmReturn" });
    const returned = await escrow.buildUnsigned(returnParts, rentalProvider.address);
    await submit(provider, returned, [rentalProvider.wallet], "RETURN_CONFIRMED", escrow.address);
    const returnedRef = partRef(returned, "escrow");
    expect(await escrow.getDeposit(funded)).toBeUndefined();
    expect(await escrow.getDeposit(returnedRef)).toMatchObject({ ...terms(amount), state: "returned" });

    const refundParts = await escrow.transitionParts(returnedRef, { action: "refund" });
    const refund = await escrow.buildUnsigned(refundParts, renter.address);
    const competingRefund = await escrow.buildUnsigned(refundParts, rentalProvider.address);
    expect(competingRefund.txHash).not.toBe(refund.txHash);
    await competingRefund.sign({ signers: [renter.wallet, rentalProvider.wallet], partial: false });
    await refund.sign({ signers: renter.wallet });
    expect(refund.signedTx).toBeUndefined();
    expect(refund.missing.map((key) => key.keyHash)).toEqual([deserializeAddress(rentalProvider.address).pubKeyHash]);
    await expect(provider.submitTx(refund.partialTx)).rejects.toThrow(/MissingVKeyWitnesses|missing.*(?:witness|signer)/i);
    console.info("DEV001 LEDGER_REJECTION missing-provider-witness");

    const before = (await provider.fetchAddressUTxOs(renter.address)).reduce((sum, item) => sum + quantity(item, assetUnit), 0n);
    await submit(provider, refund, [rentalProvider.wallet], "MUTUAL_REFUND", renter.address);
    await assertPayout(refund, returnedRef, amount);
    const after = (await provider.fetchAddressUTxOs(renter.address)).reduce((sum, item) => sum + quantity(item, assetUnit), 0n);
    expect(after - before).toBe(amount);
    assert(competingRefund.signedTx);
    await expect(provider.submitTx(competingRefund.signedTx)).rejects.toThrow(/BadInputsUTxO|Unknown.*(?:input|UTxO)|already spent/i);
    console.info(`DEV001 LEDGER_REJECTION competing-refund ${competingRefund.txHash}`);
    await expect(escrow.transitionParts(returnedRef, { action: "refund" })).rejects.toThrow("spent or unavailable");
    expect(await escrow.getDeposit(independent)).toMatchObject({ state: "funded", quantity: independentAmount });
  }, 180_000);

  it("keeps a disputed deposit locked after unauthorized resolution and allows mutual resolution", async () => {
    const amount = 7_500_000n;
    const funded = await deposit(amount, "DISPUTE_FUND");
    const disputeParts = await escrow.transitionParts(funded, { action: "openDispute", openedBy: "provider" });
    const dispute = await escrow.buildUnsigned(disputeParts, rentalProvider.address);
    await submit(provider, dispute, [rentalProvider.wallet], "DISPUTE_OPENED", escrow.address);
    const ref = partRef(dispute, "escrow");
    expect(await escrow.getDeposit(funded)).toBeUndefined();
    await rejectDuringEvaluation(ref, 3, amount, "unilateral-dispute-resolution");
    expect(await escrow.getDeposit(ref)).toMatchObject({
      ...terms(amount), state: "disputed", reserveLovelace: DEFAULT_ESCROW_RESERVE,
    });
    const settlementParts = await escrow.transitionParts(ref, { action: "resolveDispute" });
    const settlement = await escrow.buildUnsigned(settlementParts, renter.address);
    await submit(provider, settlement, [renter.wallet, rentalProvider.wallet], "DISPUTE_RESOLVED", renter.address);
    await assertPayout(settlement, ref, amount);
  }, 150_000);

  it("rejects a malformed redeemer and a malformed funded datum", async () => {
    const valid = await deposit(10n, "DECODE_FUND");
    const returnParts = await escrow.transitionParts(valid, { action: "confirmReturn" });
    await escrow.buildUnsigned(returnParts, rentalProvider.address);
    const continuation = returnParts.slice(1);

    async function rejectConfirmation(ref: EscrowRef, redeemer: number, label: string) {
      const input = await currentInput(ref);
      await expect(escrow.buildUnsigned([
        spend.plutus({ utxo: input, script: escrow.script, redeemer: { data: mConStr(redeemer, []) } }),
        ...continuation,
      ], rentalProvider.address)).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
      console.info(`DEV001 VALIDATOR_REJECTION ${label}`);
    }

    await rejectConfirmation(valid, 9, "malformed-redeemer");
    expect(await escrow.getDeposit(valid)).toMatchObject({ state: "funded", quantity: 10n });
    const malformed = await new TxBuilder({ network, provider }).build([
      output({
        address: escrow.address,
        value: { lovelace: DEFAULT_ESCROW_RESERVE, [assetUnit]: 10n },
        datum: { type: "inline", data: mConStr(0, []) },
        label: "escrow",
      }),
    ], { payer: renter.address });
    await submit(provider, malformed, [renter.wallet], "MALFORMED_FIXTURE", escrow.address);
    const bad = partRef(malformed, "escrow");
    await expect(escrow.getDeposit(bad)).rejects.toThrow("Invalid escrow datum");
    await rejectConfirmation(bad, 0, "malformed-datum");
  }, 150_000);
});
