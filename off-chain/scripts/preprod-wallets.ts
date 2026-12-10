import { constants } from "node:fs";
import { mkdir, lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { MeshWallet } from "@meshsdk/core";

const roles = ["renter", "provider"] as const;
export const preprodDirectory = join(homedir(), ".local", "share", "gauchobond", "preprod");

export function requirePreprod() {
  if (process.env.GAUCHOBOND_NETWORK !== "preprod" || process.env.GAUCHOBOND_LOCAL_DEMO === "1") {
    throw new Error("Select GAUCHOBOND_NETWORK=preprod explicitly and leave local demo mode disabled.");
  }
}

export async function preprodWallets(initialize = false) {
  requirePreprod();
  if (initialize) await mkdir(preprodDirectory, { recursive: true, mode: 0o700 });
  const owner = process.getuid?.();
  const dir = await lstat(preprodDirectory);
  if (!dir.isDirectory() || dir.uid !== owner || (dir.mode & 0o077)) throw new Error("Preprod identity directory must belong to this user and be private.");

  async function walletFor(role: typeof roles[number]) {
    const path = join(preprodDirectory, `${role}.json`);
    if (initialize) {
      try {
        const target = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
          const phrase = MeshWallet.brew();
          await target.writeFile(JSON.stringify(typeof phrase === "string" ? phrase.trim().split(/\s+/) : phrase));
          await target.sync();
        } finally { await target.close(); }
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
      }
    }
    const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let words: string[];
    try {
      const stat = await source.stat();
      if (!stat.isFile() || stat.uid !== owner || (stat.mode & 0o077) || stat.nlink !== 1) throw new Error("Unsafe Preprod identity file.");
      const data: unknown = JSON.parse(await source.readFile("utf8"));
      if (!Array.isArray(data) || ![12, 15, 18, 21, 24].includes(data.length) || !data.every((word) => typeof word === "string" && /^[a-z]+$/.test(word))) {
        throw new Error("Invalid Preprod identity file.");
      }
      words = data;
    } finally { await source.close(); }
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    if (!address.startsWith("addr_test1")) throw new Error("Expected a testnet payment address.");
    return { wallet, address };
  }
  return { renter: await walletFor("renter"), provider: await walletFor("provider") };
}
