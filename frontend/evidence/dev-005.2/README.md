# DEV-005.2 preparation timing evidence

## Diagnosis on the preserved demo

The accepted checkout was `8f35bdeeed7884e545f69ff428c07dafc7007eb1`. The original GauchoBond processes continued to serve the loopback workspace on port 5173 with Node 24.10.0, Vite 8.4.2, MeshJS 2.0.1, and native ARM64 Yaci. The API and signer were separate loopback listeners. The process outputs went to the original terminal and no archived request log was available. The VM reported NTP synchronization. The Yaci genesis had network magic 42, Unix system start 1797057315 and one-second slots. The indexer reported slot 2151 at 07:11:06 UTC. A later node sample progressed to slot 2256 with 100% sync. The indexed time matched the genesis and slot.

Unsigned 100 Test USD probes on December 12, 2026 reproduced the browser behavior on that live demo. Each body remained retrievable from the API, with no indexed submission and both selected payer inputs still unspent. The original failed preparations were neither signed nor submitted.

| Probe | Browser UTC | API expiry UTC | Indexed slot / valid-until slot | Review |
| --- | --- | --- | --- | --- |
| Synchronized Chromium | 07:11:37.114 | 07:16:37.058 | 2182 / 2481 | 5:00, Sign enabled |
| Chromium six minutes ahead | 07:17:37.167 | 07:16:37.551 | 2182 / 2482 | Expired, Sign disabled |
| Prepare again in the offset browser | 07:17:37.167 | 07:16:39.190 | 2184 / 2484 | Expired, Sign disabled |

The old `frontend/src/model.ts` subtracted Chromium's wall-clock time from an API-generated UTC expiry. `App.tsx` fed `Date.now()` into the countdown and both action guards. The replacement was a different valid body, with the same local presentation error. This reproduced a frontend misclassification. The actual Edge wall clock was outside the VM and was unavailable for direct measurement. The DEV-005.1 diff retained the same expiry code. Its previous native Chromium runs used the VM's clock and never exercised a browser whose clock was already past the server deadline at creation.

## Corrected build

The frontend receives the server timestamp from the REST API or the local demo proxy and derives remaining time using the browser's monotonic clock. The server keeps the existing five-minute TTL and ledger validity bounds. Before signing preflight, adding a shared witness, or relaying, it checks expiration and live inputs. The API distinguishes expiry, changed inputs, and temporary provider failures. Recovery builds a new body and begins with zero approvals.

Six browser checks on a separate Yaci chain included two independent Chromium contexts. With the renter clock six minutes ahead, the funding review displayed **5:00**, **0/1 signatures**, and enabled **Sign transaction**. The renter funded 100 Test USD and the provider discovered it. On the warmed chain the expiry scenario blocked signing and submission, then replaced `83c760929ad81524396ded93395c0f01c613649ebf3d36fda428fec154422ab7` with `7e88805ff37e60fb3012dac1c1398ba301143633f46fab643c745ef43efd647f` at 0/1 approvals and with signing enabled. API integration checked the actual server expiry rule at the wall-clock and slot boundaries, stale inputs, and provider failures.

| Confirmed local event | Yaci hash |
| --- | --- |
| Fund 100 Test USD | `6fd5fd8286503226a3b7d8c0cadf3c8c8554cd067f35ba659a30716913426632` |
| Vehicle return | `fa5b738925844d5086c3017e1faed63d92f3584aa60538b8f2f1684e5ffff980` |
| Mutual refund | `ae0244a575072fee5cde298241e5cccd2a32298e81684ed245e41645e9ba5775` |
| Independent dispute funding | `d7465dae885627387f088673dc3778abae90977b375edb0921e2fbd1006d8b47` |
| Dispute opened | `cb164ffac754a2de9c938d29539157c4c3e82cecd8c0ef5dea496ed60421abb9` |
| Mutual dispute resolution | `a6e2bf05fdf9183fcd9a28265508d40e586eae1554a5db8f6b8ae9e3b67efec7` |

Both independent contexts retrieved each settled history. The refund returned exactly **100 Test USD and 4 ADA**, and resolution returned **7.5 Test USD and 4 ADA**. The indexer verified each payout and the consumed escrow output. The renter's confirmed balance went from **500 Test USD and 209.823851 ADA** to **400 Test USD and 205.638770 ADA** after paying the **0.185081 ADA** funding fee and locking the refundable reserve. After refund the renter held **500 Test USD and 209.338475 ADA**, and the provider held **0 Test USD and 209.699124 ADA**. Observed fees and balances reconciled across the valid transactions.

The live diagnostic demo was preserved while implementation and testing ran in a separate checkout.

The targeted read-only Preprod browser run returned the new server time header and both accepted settled histories with demo signing disabled. The accepted reference output remains live, and the compiled validator hash matches the previous deployment. The run used a temporary registry copy and submitted no public transactions. [Accepted Preprod evidence](../../../off-chain/PREPROD.md)
