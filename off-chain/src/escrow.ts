import { addressToData } from "@contracts-library/meshjs";
import {
  cst,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr,
  networkConfig,
  output,
  serializeData,
  spend,
  TxBuilder,
  type BuiltTx,
  type Data,
  type IFetcher,
  type NetworkInput,
  type PayerSnapshotInput,
  type TxPart,
  type UTxO,
} from "@meshsdk/core";
import { bundledBlueprint, findValidator, LANGUAGE_VERSION } from "./contract.js";

export type EscrowRef = Readonly<{ txHash: string; outputIndex: number }>;
export type DepositTerms = Readonly<{
  renter: string;
  provider: string;
  policyId: string;
  assetName: string;
  quantity: bigint;
}>;
export type EscrowState = "funded" | "returned" | "disputed";
export type EscrowDeposit = DepositTerms & {
  ref: EscrowRef;
  state: EscrowState;
  reserveLovelace: bigint;
};
export type EscrowPayer = string | PayerSnapshotInput;
export type EscrowTransition =
  | { action: "confirmReturn" | "refund" | "resolveDispute" }
  | { action: "openDispute"; openedBy: "renter" | "provider" };

const stateOrder = ["funded", "returned", "disputed"] as const;
export const escrowRedeemerIndex = Object.freeze({ confirmReturn: 0, refund: 1, openDispute: 2, resolveDispute: 3 });
const maxQuantity = 2n ** 64n - 1n;
export const DEFAULT_ESCROW_RESERVE = 4_000_000n;

export function escrowPaymentAddress(value: string, networkId: number): string {
  const address = cst.Address.fromBech32(value);
  if ((!address.asBase() && !address.asEnterprise()) || address.getNetworkId() !== networkId ||
      !deserializeAddress(value).pubKeyHash) {
    throw new Error("Participants must use key-controlled base or enterprise addresses on the selected network");
  }
  return address.toBech32().toString();
}

function validateTerms(terms: DepositTerms, networkId: number): DepositTerms {
  const renter = escrowPaymentAddress(terms.renter, networkId);
  const provider = escrowPaymentAddress(terms.provider, networkId);
  if (deserializeAddress(renter).pubKeyHash === deserializeAddress(provider).pubKeyHash) {
    throw new Error("Renter and provider must have distinct payment keys");
  }
  if (!/^[0-9a-f]{56}$/.test(terms.policyId) || !/^(?:[0-9a-f]{2}){0,32}$/.test(terms.assetName)) {
    throw new Error("Expected an exact native asset policy ID and hex asset name");
  }
  if (typeof terms.quantity !== "bigint" || terms.quantity <= 0n || terms.quantity > maxQuantity) {
    throw new Error("Deposit quantity must be a positive bigint within the native asset range");
  }
  return { ...terms, renter, provider };
}

function depositDatum(terms: DepositTerms, state: EscrowState): Data {
  return mConStr(0, [
    addressToData(terms.renter),
    addressToData(terms.provider),
    terms.policyId,
    terms.assetName,
    terms.quantity,
    mConStr(stateOrder.indexOf(state), []),
  ]);
}

type DepositJson = {
  constructor: number | bigint;
  fields: [Data, Data, { bytes: string }, { bytes: string }, { int: number | bigint }, { constructor: number | bigint }];
};

function readDatum(cbor: string, networkId: number): { terms: DepositTerms; state: EscrowState } {
  const data = deserializeDatum<Data>(cbor);
  const raw = data as unknown as DepositJson;
  if (Number(raw?.constructor) !== 0 || !Array.isArray(raw.fields) || raw.fields.length !== 6) {
    throw new Error("Invalid escrow datum");
  }
  const [renter, provider, policy, name, quantity, encodedState] = raw.fields;
  const state = stateOrder[Number(encodedState?.constructor)];
  if (state === undefined || typeof policy?.bytes !== "string" || typeof name?.bytes !== "string" ||
      (typeof quantity?.int !== "bigint" && !Number.isSafeInteger(quantity?.int))) {
    throw new Error("Invalid escrow datum fields");
  }
  const terms = validateTerms({
    renter: cst.serializePlutusAddressToBech32(serializeData(renter, "JSON"), networkId),
    provider: cst.serializePlutusAddressToBech32(serializeData(provider, "JSON"), networkId),
    policyId: policy.bytes,
    assetName: name.bytes,
    quantity: BigInt(quantity.int),
  }, networkId);
  if (serializeData(data, "JSON") !== serializeData(depositDatum(terms, state))) {
    throw new Error("Escrow datum does not match the expected field shapes");
  }
  return { terms, state };
}

function escrowValue(terms: DepositTerms, reserveLovelace: bigint) {
  return { lovelace: reserveLovelace, [terms.policyId + terms.assetName]: terms.quantity };
}

function checkRef(ref: EscrowRef) {
  if (!/^[0-9a-f]{64}$/.test(ref.txHash) || !Number.isSafeInteger(ref.outputIndex) || ref.outputIndex < 0) {
    throw new Error("Invalid escrow output reference");
  }
}

/** Plans escrow transactions without holding a wallet or signing key. */
export class EscrowTransactions {
  readonly script: { code: string; version: typeof LANGUAGE_VERSION };
  readonly address: string;
  private readonly builder: TxBuilder;
  private readonly networkId: number;

  constructor(private readonly provider: IFetcher, network: NetworkInput) {
    if (!bundledBlueprint) throw new Error("Build the Aiken blueprint before starting escrow transactions");
    this.builder = new TxBuilder({ provider, network });
    this.networkId = networkConfig(network).networkId;
    this.script = {
      code: findValidator(bundledBlueprint, "escrow.spend"),
      version: LANGUAGE_VERSION,
    };
    this.address = this.builder.scriptAddress(this.script);
  }

  private async findInput(ref: EscrowRef): Promise<UTxO | undefined> {
    checkRef(ref);
    // A transaction's historical outputs can remain indexed after spending.
    return (await this.provider.fetchAddressUTxOs(this.address)).find((utxo) =>
      utxo.input.txHash === ref.txHash && utxo.input.outputIndex === ref.outputIndex
    );
  }

  /** Decodes an indexed output without making a claim about its ancestry or unspent status. */
  decodeOutput(utxo: UTxO): EscrowDeposit {
    if (utxo.output.address !== this.address || !utxo.output.plutusData) {
      throw new Error("Expected a script output with an inline escrow datum");
    }
    const { terms, state } = readDatum(utxo.output.plutusData, this.networkId);
    const amounts = new Map(utxo.output.amount.map(({ unit, quantity }) => [unit, BigInt(quantity)]));
    const reserveLovelace = amounts.get("lovelace") ?? 0n;
    if (utxo.output.amount.length !== 2 || reserveLovelace <= 0n ||
        amounts.get(terms.policyId + terms.assetName) !== terms.quantity) {
      throw new Error("Escrow output value does not match its datum");
    }
    return { ...terms, ref: utxo.input, state, reserveLovelace };
  }

  async getDeposit(ref: EscrowRef): Promise<EscrowDeposit | undefined> {
    const utxo = await this.findInput(ref);
    return utxo === undefined ? undefined : this.decodeOutput(utxo);
  }

  fundingParts(terms: DepositTerms, reserveLovelace = DEFAULT_ESCROW_RESERVE): TxPart[] {
    const checked = validateTerms(terms, this.networkId);
    if (typeof reserveLovelace !== "bigint" || reserveLovelace <= 0n || reserveLovelace > maxQuantity) {
      throw new Error("The ADA reserve must be a positive bigint within the lovelace range");
    }
    return [
      guard.pubKey({ address: checked.renter }),
      output({
        address: this.address,
        value: escrowValue(checked, reserveLovelace),
        datum: { type: "inline", data: depositDatum(checked, "funded") },
        label: "escrow",
      }),
    ];
  }

  /** Balance and evaluate the proposed parts. The result has no signatures. */
  buildUnsigned(parts: readonly TxPart[], payer: EscrowPayer, signal?: AbortSignal): Promise<BuiltTx> {
    return this.builder.build(parts, { payer, signal });
  }

  async transitionParts(ref: EscrowRef, transition: EscrowTransition): Promise<TxPart[]> {
    const input = await this.findInput(ref);
    if (!input) throw new Error("Escrow output is spent or unavailable");
    const deposit = this.decodeOutput(input);
    const { action } = transition;
    let next: EscrowState | undefined;
    let signers: readonly string[];
    switch (action) {
      case "confirmReturn":
        if (deposit.state !== "funded") throw new Error("Return confirmation requires a funded deposit");
        next = "returned";
        signers = [deposit.provider];
        break;
      case "refund":
        if (deposit.state !== "returned") throw new Error("Mutual refund requires a confirmed return");
        signers = [deposit.renter, deposit.provider];
        break;
      case "openDispute":
        if (deposit.state === "disputed") throw new Error("The deposit is already disputed");
        if (transition.openedBy !== "renter" && transition.openedBy !== "provider") {
          throw new Error("Select the participant opening the dispute");
        }
        next = "disputed";
        signers = [deposit[transition.openedBy]];
        break;
      case "resolveDispute":
        if (deposit.state !== "disputed") throw new Error("Resolution requires a disputed deposit");
        signers = [deposit.renter, deposit.provider];
        break;
      default:
        throw new Error("Unknown escrow transition");
    }
    return [
      spend.plutus({
        utxo: input,
        script: this.script,
        redeemer: { data: mConStr(escrowRedeemerIndex[action], []) },
      }),
      ...signers.map((address) => guard.pubKey({ address })),
      output({
        address: next ? this.address : deposit.renter,
        value: escrowValue(deposit, deposit.reserveLovelace),
        datum: {
          type: "inline",
          data: next ? depositDatum(deposit, next) : mConStr(0, [ref.txHash, ref.outputIndex]),
        },
        label: next ? "escrow" : "refund",
      }),
    ];
  }
}
