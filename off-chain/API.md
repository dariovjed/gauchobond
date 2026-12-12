# GauchoBond escrow API

Run the API with Node.js 22.13 or later and the repository's existing Aiken, Just and Docker setup. The service uses Fastify for HTTP, MeshJS for unsigned transactions and witness verification, and the Yaci transaction index for confirmation and deposit history. The API listens on loopback by default.

## Start locally

From the repository root, start `just -f devnet/Justfile dev` in one terminal and leave it running. Copy the printed `INDEXER_URL` into the API terminal. Set the policy and hex asset name of the native asset already issued on that devnet. The automated API test issues its own disposable mock asset and exercises the entire workflow without manual wallets.

```sh
export INDEXER_URL='http://<yaci-bridge-ip>:8080/api/v1/'
export GAUCHOBOND_ASSET_POLICY='<56 lowercase hex characters>'
export GAUCHOBOND_ASSET_NAME='<hex asset name, up to 64 characters>'
just api
```

| Environment variable | Default or meaning |
| --- | --- |
| `INDEXER_URL` | Required. Base URL of the Yaci-compatible server. |
| `GAUCHOBOND_ASSET_POLICY`, `GAUCHOBOND_ASSET_NAME` | Required. One native asset for this API instance. Use an empty string for an empty asset name. |
| `GAUCHOBOND_API_HOST`, `GAUCHOBOND_API_PORT` | `127.0.0.1` and `3000`. |
| `GAUCHOBOND_NETWORK` | `local` uses Yaci with genesis magic `42`. `preprod` uses the guarded Koios adapter with magic `1`. |
| `GAUCHOBOND_PROVIDER`, `KOIOS_API_TOKEN` | Optional provider override consistent with the selected network and optional external Koios token for Preprod. |
| `GAUCHOBOND_API_DB` | `gauchobond-api.sqlite` in the API working directory. Use `:memory:` for a disposable session. |

The OpenAPI 3.1 spec is served at `GET /openapi.json`. Export it without starting the API with `npm --prefix off-chain run --silent api:openapi > /tmp/gauchobond-openapi.json`. The [OpenAPI source](src/api/openapi.ts) also defines the request schemas used by the running service.

Run `just test-api` for API unit checks, `just test-integration` for the Docker-based HTTP and scaffold integration tests, or `just build` and `just test` for the complete suite. The integration runner removes its own container, network, volume and temporary reference file. Stop the API and interactive devnet with Ctrl+C in their respective terminals. Keep the reference database for the lifetime of the chain if you want old deposit IDs to remain discoverable.

## Prepare, sign and submit

1. Call `GET /ready` to check the indexer and see the configured chain and asset. `GET /health` checks the HTTP process.
2. `POST /v1/deposits/prepare` with `{"renter":"<address>","provider":"<address>","quantity":"12500000"}`. The optional `reserveLovelace` defaults to `"4000000"`. The renter pays for funding. Quantities and lovelace are decimal strings in base units.
3. Inspect the unsigned transaction and the response fields. `bodyHash` identifies the immutable transaction body. `depositId` is the original funding hash and output index. `expectedOutputRef` is the output this transaction is expected to create. The response also provides the asset, amount, reserve, signer key hashes and roles, payer input references, fee, collateral at risk and validity bounds in slots.
4. Each required signer inspects and signs the **same** `unsignedCbor` in their own wallet. A CIP-30 wallet can return a witness set with `walletApi.signTx(unsignedCbor, true)`. Pass back the CBOR witness set from each signer. For refund and dispute resolution, collect both participants' sets before submission.
5. `POST /v1/transactions/submit` with `{"bodyHash":"<prepared hash>","witnessSets":["<renter witness set>","<provider witness set>"]}` using only the witnesses required by the selected operation. The API verifies the signatures against its prepared body and assembles the final transaction. Its `202` response includes the hash, `submitted` or `confirmed`, and a `duplicate` flag. Poll `GET /v1/transactions/{hash}` for indexed `confirmed` or `invalid`. A `submitted` status means the relay accepted the transaction. If the result is uncertain, query the same hash before rebuilding.
6. Look up `GET /v1/deposits/{id}` after submitting funding. Use `encodeURIComponent(id)` to encode the `#` in the path as `%23`. The response includes `state`, `currentRef`, `settlementRef`, `terms`, and `history`. A settled deposit has `currentRef: null` and a `settlementRef` pointing to the renter's payout.

For independent signing, `GET /v1/transactions/{hash}/preparation` returns the original unsigned body and its `expiresAt` timestamp while the plan is retained. Share the body hash only with the relevant participants. The response contains public payment addresses and inputs for the signers' review.

Each transition is `POST /v1/deposits/{id}/{operation}/prepare` with `{"payer":"<participant address>","currentRef":"<current hash>#0"}`. `currentRef` must be the one returned by lookup, including its actual output index.

| Operation | Payer | Required authorization |
| --- | --- | --- |
| `return` | Rental provider | Rental provider |
| `refund` | Either participant | Renter and rental provider |
| `dispute` | Either participant | The payer opens the dispute |
| `resolve` | Either participant | Renter and rental provider |

For a script spend the payer needs spendable ADA and separate collateral. Coin selection reads UTxOs at the exact payer address. Keep suitable funds there when testing with a wallet that uses several addresses. Inspect `feeLovelace`, `payerInputs` and `collateral` before signing. An address supplied to the API conveys no proof of ownership. The required transaction witnesses and the ledger enforce permissions.

An error response has the form `{"error":{"code":"STALE_PLAN","message":"…","requestId":"req-1"}}`. Refresh the deposit and rebuild after `STALE_PLAN`, then collect fresh witnesses. `MISSING_SIGNATURES` calls for the missing witness sets on the existing body. `INVALID_WITNESS` means a set failed to verify against that body. A provider outage returns a structured `503`. Request logging records the route template and status without bodies, addresses, witnesses or provider responses.

## Tracking and limits

### Participant deposit discovery

`GET /v1/wallets/{address}/deposits?page=1` lists confirmed, application-registered deposits for one exact public test payment address. Use `nextPage` to continue. A page checks up to four registry entries and may have no matches. Start again at page 1 to check for newly registered deposits. Discovery covers at most 250 pages. An exact original funding reference can still be looked up directly.

The API selects funding references from the SQLite namespace for the configured chain genesis and test asset. It checks each confirmed funding output and matches the address against its verified renter and provider, then follows the same verified lineage as direct lookup. This also works with existing registry entries. Discovery shares the script UTxO snapshot and bounded lineage history within a page. Unconfirmed, unregistered or unrelated lookalike outputs are excluded.

Address filtering is public and provides no authentication or signing authorization. It returns public chain-derived state only. Rental labels stay in browser storage. The configured network, chain genesis and test asset select the registry namespace. Local Yaci and Preprod references cannot be discovered across namespaces.

### Shared authorization and wallet holdings

A newly created preparation may return `authorizationToken`. Its bearer scope is the specific `bodyHash` and `depositId`. `POST /v1/transactions/{hash}/authorization` takes `{ depositId, token }` and returns the immutable preparation, signed key hashes and phase. Add `witnessSet` to record one verified required vkey witness on that body. Extra witness data is discarded. Responses never return the token or retained witness CBOR. The legacy hash lookup still serves the unsigned draft for independent signers and does not disclose shared progress. A repeated build of an identical body does not reissue its sharing token.

Use `{ bodyHash, authorization: { depositId, token } }` at `/v1/transactions/submit` to submit stored signatures, or use the original `{ bodyHash, witnessSets }` contract. A sharing code enables relay of that exact transaction only after all required signatures exist. It is not a signer credential. Share it privately. The frontend puts the capability in the URL fragment and keeps it out of localStorage and sessionStorage. The API keeps preparation progress in bounded process memory. Expired preparations reject new signatures and submission. Restart the approval flow with a fresh body after expiry, stale inputs or API restart.

`GET /v1/wallets/{address}/balance` reads indexed UTxOs for one testnet key-controlled payment address. It returns decimal-string totals for the configured asset, lovelace, and ADA-only outputs. These totals exclude assets at escrow script addresses. They can include ADA usable for collateral or inputs used by an unconfirmed transaction. They are address holdings rather than a wallet-wide or spend-availability estimate.

Deposit history includes the indexed confirmation time when supplied by the provider. It reports a fee input address only when every non-escrow input comes from the same known participant payment address.

SQLite stores only the agreed funding references and the funding transaction validity deadline. The API registers an origin after verifying the renter's witness for a prepared funding transaction. Lookups re-read that exact output and verify each consuming input, escrow spend redeemer, continuation or payout on chain. An equivalent funded output at the same address has a separate identity. A payout must match the full renter address, carry the exact asset and ADA reserve, and identify the consumed UTxO in its receipt.

The API follows up to 250 indexed script-address transactions when it needs to reconstruct a spent lineage. Missing or ambiguous evidence returns `LINEAGE_UNAVAILABLE`. Confirmation is an indexed inclusion and may be affected by a chain rollback. Keep the devnet running, and restart the API after resetting it so the reference store scopes records to the new genesis and asset.

Preparations accept signatures for up to five minutes, subject to the on-chain validity interval. The bounded in-memory cache retains recent expired and submitted records for recovery and confirmation checks. After a process restart, query confirmation and prepare a new body if needed. The validity interval governs the prepared transaction. Escrow funds have no timeout, and disputes can remain locked if the parties disagree.

Preparation responses carry `X-GauchoBond-Server-Time` as API Unix epoch milliseconds. The frontend compares this value with the immutable preparation expiry and counts down using elapsed monotonic time. Keep the header available when proxying the API or local demo responses. The API rechecks the wall-clock deadline, the chain slot, and payer, collateral and escrow inputs before signing preflight, shared witness acceptance, and relay. A confirmed deadline returns `PREPARATION_EXPIRED`. Changed inputs retain `STALE_PLAN`. Provider outages retain their retryable error, and missing timing blocks browser actions until timing can be checked.

The relay accepts only witnesses for transactions prepared by the current API process. The API targets a single instance without production authentication or cross-origin browser access. The [Preprod guide](PREPROD.md) tracks public-provider and lifecycle validation separately. No wallet secrets or private keys belong in API requests or configuration.
