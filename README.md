# GauchoBond

GauchoBond is FarmearLab's noncustodial Cardano escrow for refundable vehicle rental security deposits. The renter locks the deposit in a smart contract. The provider confirms the vehicle return, and both parties approve the same transaction to refund the renter. Either party can open a dispute. Resolution also requires both approvals and returns the protected asset and refundable ADA reserve to the renter. Funds can stay locked if the parties cannot agree.

Rental payments are outside the escrow. The local and Preprod test assets have no monetary backing or real-world value.

## Run it

From a clean clone on Linux ARM64, use Node.js with npm, Aiken, Just, Docker with Compose, Python 3, and the util-linux terminal recorder. The verified stack used Ubuntu 26.04.1 LTS, Node.js 24.10.0, Aiken 1.1.24, Just 1.59.0, Docker Compose 2.40.3 and native ARM64 Yaci DevKit 0.12.0. The build uses the committed npm and Aiken lockfiles. The [devnet guide](devnet/README.md) lists the pinned Docker image and network prerequisites.

~~~sh
git clone https://github.com/dariovjed/gauchobond.git
cd gauchobond
just build
just test
~~~

**Local demo.** Run `just demo`, wait for readiness, then open http://127.0.0.1:5173. The API is ready when `/api/ready` reports `local`. The demo creates two disposable test identities and a fresh asset on Yaci. Ctrl+C removes that run's services and chain. See the [technical demo](frontend/TECHNICAL-DEMO.md) and [browser setup](frontend/README.md).

**Cardano Preprod.** From the repository root, load the public template and run the one-command launcher. Port 5173 is for the web workspace and port 3000 is the default for its API. Both bind to loopback. The same readiness endpoint reports `preprod`. Ctrl+C stops the web and API processes.

~~~sh
cp .env.example .env.local          # Run once. Keep local configuration private.
set -a
. ./.env.local
set +a
just frontend
~~~

Set an optional `KOIOS_API_TOKEN` in the ignored `.env.local` or export it after loading the template. The launcher passes it to the API process. Anonymous Koios has rate and availability limits. A fresh installation has an empty local registry. The [read-only evidence procedure](off-chain/PREPROD.md#track-published-deposits-from-a-fresh-checkout) explains how to open the two published deposits in the browser without wallets or team data.

## Cardano architecture

- **On-chain.** An Aiken Plutus V3 spending validator uses ContractsLibrary Aiken v0.2.0 for participant authorization. The [escrow specification](spec/escrow.md) defines the state transitions and value checks.
- **API.** Fastify and MeshJS 2.0.1 build unsigned transactions, verify witnesses, relay signed transactions and reconstruct chain history. SQLite tracks funding references. See the [REST and signing guide](off-chain/API.md).
- **Web and development network.** React, TypeScript and Vite power the workspace. Yaci DevKit runs a disposable local chain. The retained GiftCard + ContractsLibrary Settings example runs in the local scaffold regression.

## Public Preprod deployment

| Item | Value |
| --- | --- |
| Network | Cardano Preprod, network magic 1 |
| Plutus V3 validator hash | a3763e80569eab92a8ef46b329f504ca9f151f2823544749345e4552 |
| Escrow address | addr_test1wz3hv05q2602hy4gaartx204qn9f79gl9q34g36fx30y25sfgqcsy |
| Reference script UTxO | fe09eb52bf3a32eaf04ef29cb516dedd492cd28d60c8261c8aab179d32c63cc4#0 |
| Test asset | GB-PREPROD-TEST |
| Test asset policy ID | a3692c15497ff4b880e16be58ade3006c30f1e2602da3fd04a1d8f2e |

The seven confirmed transactions cover deployment, two funded deposits, return confirmation, refund, dispute and resolution. [Deployment](https://preprod.cexplorer.io/tx/fe09eb52bf3a32eaf04ef29cb516dedd492cd28d60c8261c8aab179d32c63cc4) · [Refund](https://preprod.cexplorer.io/tx/3a12522741b68d12d689dc151e2e9d56828c010640d83d537124a173c6885d7f) · [Dispute resolution](https://preprod.cexplorer.io/tx/df9dda337d50699abe2ab4f6ba53eec12912ad7d4bac83e414d80fb592e4b1ec) · [Full transaction record](off-chain/PREPROD.md)

## Demo evidence and limits

[Dashboard](frontend/evidence/dev-005/01-dashboard.png) · [Wallet on mobile layout](frontend/evidence/dev-005/12-wallet-mobile.png) · [Provider deposit discovery](frontend/evidence/dev-005.1/dev0051-provider-discovery.png) · [Mutual approval](frontend/evidence/dev-005/10-authorization-complete.png) · [Dispute resolution](frontend/evidence/dev-005.1/dev0051-provider-resolved.png)

The browser demo uses disposable local wallets. Dedicated programmatic test wallets signed the Preprod transactions. The browser verified public Preprod deposit histories in read-only mode. The web app implements a CIP-30 adapter. Live external wallet compatibility remains unverified. Share pending approvals through the private preparation link. Rental labels stay in the current browser. See [security and release readiness](RELEASE-READINESS.md) for the trust boundaries.

## Team and prior work

**FarmearLab** · [Dario Velazco (dariovjed)](https://github.com/dariovjed), project contributor and repository owner.

The GauchoBond concept predates the hackathon and had a conceptual Solana prototype. The Cardano implementation was developed from scratch during the hacking phase. The [first commit](https://github.com/dariovjed/gauchobond/commit/4ff300d0e5fb32a41b0c41c863ec14e846b57bb0) is the generated cardano-init v0.6.1 scaffold. The implementation builds on the open-source [cardano-init](https://github.com/input-output-hk/cardano-init), [ContractsLibrary](https://github.com/input-output-hk/contracts-library), [Aiken](https://aiken-lang.org), [MeshJS](https://meshjs.dev) and [Yaci DevKit](https://github.com/bloxbean/yaci-devkit).
