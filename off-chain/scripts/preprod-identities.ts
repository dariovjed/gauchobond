import { preprodWallets } from "./preprod-wallets.js";

try {
  const { renter, provider } = await preprodWallets(true);
  console.log(JSON.stringify({ network: "preprod", renter: renter.address, provider: provider.address }));
} catch {
  console.error("Could not initialize the dedicated Preprod identities. Check network configuration and identity directory permissions.");
  process.exitCode = 1;
}
