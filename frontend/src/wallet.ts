import { bech32 } from "@scure/base";
import type { Identity, Preparation } from "./api";

type Cip30Api = { getNetworkId(): Promise<number>; getChangeAddress(): Promise<string>; signTx(unsigned: string, partial: boolean): Promise<string> };
export type WalletExtension = { name: string; enable(): Promise<Cip30Api> };
export type Signer = Identity & { sign(draft: Preparation): Promise<string> };

export function paymentKeyHash(address: string) {
  try {
    const { words } = bech32.decode(address as `addr_test1${string}`, 120);
    return Array.from(bech32.fromWords(words).slice(1, 29), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch { return undefined; }
}

export function discoverWallets(source: Record<string, unknown> | undefined = (window as unknown as { cardano?: Record<string, unknown> }).cardano) {
  return Object.entries(source ?? {}).filter(([, value]) => {
    const wallet = value as Partial<WalletExtension> | undefined;
    return typeof wallet?.enable === "function" && typeof wallet.name === "string";
  }) as [string, WalletExtension][];
}

export async function connectWallet(extension: WalletExtension): Promise<Signer> {
  let wallet: Cip30Api;
  try { wallet = await extension.enable(); }
  catch { throw new Error("The wallet connection was declined or could not be completed."); }
  const identity = async () => {
    if (await wallet.getNetworkId() !== 0) throw new Error("Switch the wallet to the test network used by this workspace.");
    const raw = (await wallet.getChangeAddress()).toLowerCase();
    if (!/^(?:(?:00|20)[0-9a-f]{112}|60[0-9a-f]{56})$/.test(raw)) {
      throw new Error("The wallet must supply a testnet base or enterprise payment address.");
    }
    const bytes = Uint8Array.from(raw.match(/../g)!, (hex) => parseInt(hex, 16));
    return { address: bech32.encode("addr_test", bech32.toWords(bytes), 120), keyHash: raw.slice(2, 58) };
  };
  const connected = await identity();
  return { name: extension.name, ...connected, sign: async (draft) => {
    const current = await identity();
    if (current.address !== connected.address) throw new Error("The wallet account changed. Reconnect before signing.");
    if (!draft.requiredSigners.some(({ keyHash }) => keyHash === current.keyHash)) throw new Error("This wallet is outside the required signers.");
    try { return await wallet.signTx(draft.unsignedCbor, true); }
    catch { throw new Error("The wallet declined signing or could not sign this transaction."); }
  } };
}
