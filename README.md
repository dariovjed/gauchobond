# gauchobond

GauchoBond is a non-custodial Cardano escrow for refundable vehicle rental security deposits. This slice covers deposit funding, return confirmation, mutual refunds, and disputes with mutual resolution. See the [escrow specification](spec/escrow.md) for the authorization and settlement rules.

## Architecture

```
gauchobond/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken
├── off-chain/                  # MeshJS (TypeScript)
├── devnet/                     # Yaci DevKit (Docker Compose)
├── blueprint/                  # CIP-57 Plutus blueprint (drop or build plutus.json here)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## Quick Start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

The tests use the [pinned native ARM64 Yaci image](devnet/README.md), disposable local wallets, and a mock native asset. The original GiftCard + Settings integration still runs alongside the escrow scenarios.

## Escrow transaction interface

`EscrowTransactions` in `off-chain/src/escrow.ts` takes a chain fetcher and network configuration. `fundingParts(terms, reserveLovelace?)` plans a deposit with a caller-supplied policy ID, hex asset name, and quantity in base units. `getDeposit(ref)` reads a current unspent deposit. `transitionParts(ref, transition)` plans return confirmation, mutual refund, dispute opening, or mutual dispute resolution.

Pass the resulting parts and a public payer address or UTxO snapshot to `buildUnsigned`. MeshJS balances the transaction and evaluates its scripts before returning unsigned CBOR. For mutual settlements, both wallets sign that same transaction body. The caller submits the signed transaction and checks inclusion through the provider.

## Escrow REST API

`just api` starts the local backend. It prepares unsigned transactions, verifies external witnesses, relays verified escrow transactions, and reconstructs deposit history from the original funding reference. See the [API startup and signing instructions](off-chain/API.md) and `GET /openapi.json` for the request and response schemas.

## Web workspace

Run `just demo` to start a disposable Yaci chain, API, local signing harness and React workspace. Run `just web` for browser-wallet mode against a running API. See the [walkthrough and configuration](frontend/README.md).

## Cardano Preprod

Run `just frontend` with the [Preprod environment template](.env.example). The [deployment and validation guide](off-chain/PREPROD.md) records the public transactions, confirmed funding, provider capabilities, and the API and frontend configuration.

- Plutus V3 script hash `a3763e80569eab92a8ef46b329f504ca9f151f2823544749345e4552`
- Preprod escrow address `addr_test1wz3hv05q2602hy4gaartx204qn9f79gl9q34g36fx30y25sfgqcsy`
- Reference script UTxO `fe09eb52bf3a32eaf04ef29cb516dedd492cd28d60c8261c8aab179d32c63cc4#0`. [Preprod deployment transaction](https://preprod.cexplorer.io/tx/fe09eb52bf3a32eaf04ef29cb516dedd492cd28d60c8261c8aab179d32c63cc4)
- Test asset `GB-PREPROD-TEST`, policy `a3692c15497ff4b880e16be58ade3006c30f1e2602da3fd04a1d8f2e`. [Preprod test asset](https://preprod.cexplorer.io/asset/asset1xx409wjd3ddnz70vtwmrheqhlfv2ccz6h9zn09)

## Development

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

The Docker runner passes the local connection values to automated tests. For interactive work, export the runner's `INDEXER_URL` and `YACI_ADMIN_URL` in the shell running the off-chain commands. Keep per-user credentials in the environment or the ignored `off-chain/.env.local`.

Initialize the pinned Cardano documentation and project skills with `git submodule update --init .agents/cardano-dev-skills`.

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission logic written in TypeScript.

```bash
just build-off-chain
just test-off-chain
```

## contracts-library (beta)

The gift card is gated by a **Settings** instance from IOG's [contracts-library](https://github.com/input-output-hk/contracts-library): while its `pause_protocol` flag is `true`, no gift card can be redeemed. The Settings validator ships precompiled in `@contracts-library/meshjs`, so it isn't in `blueprint/plutus.json`. Drive it from the off-chain component, launching Settings before creating any gift card:

```bash
just -f off-chain/Justfile settings-init          # launch Settings (unpaused); saves settings.json
just -f off-chain/Justfile create <name> <lovelace>
just -f off-chain/Justfile pause                  # redeeming now fails
just -f off-chain/Justfile unpause
just -f off-chain/Justfile redeem <create-tx-hash>
```

The library is pre-release and not audited: its behavior and script hashes may change between v0.x versions.

## Devnet: Yaci DevKit

The [devnet guide](devnet/README.md) describes the pinned Linux ARM64 Docker setup. `just test-integration` builds the blueprint, starts a throwaway chain, runs the indexer smoke test and the GiftCard + Settings transaction lifecycle, and tears it down. `just -f devnet/Justfile dev` runs an interactive development instance until Ctrl-C.

```bash
just test-integration
```

## Network

The Docker baseline uses the local chain's slot configuration and network magic **42**. The public validation uses `GAUCHOBOND_NETWORK=preprod` with network magic **1** and the Koios provider. Local tests require no public provider account.
