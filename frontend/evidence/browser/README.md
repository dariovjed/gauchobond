# DEV-003.1 browser evidence

These screenshots show the actual GauchoBond application in native ARM64 Chromium 160.0.8195.19, using the REST API, the isolated demo signer, and a disposable local Yaci chain. **Test USD** and ADA shown here are local test assets.

| View | Viewport | Screenshot |
| --- | --- | --- |
| Renter dashboard and empty states | 1440 × 900 | [01-dashboard.png](01-dashboard.png) |
| Deposit creation form | 1440 × 900 | [02-create-deposit.png](02-create-deposit.png) |
| Funded deposit | 1440 × 900 | [03-funded-deposit.png](03-funded-deposit.png) |
| Vehicle return confirmed | 1440 × 900 | [04-vehicle-returned.png](04-vehicle-returned.png) |
| Refund review awaiting the second signature | 1440 × 900 | [05-mutual-signature-pending.png](05-mutual-signature-pending.png) |
| Refund confirmed on chain | 1440 × 900 | [06-refund-confirmed.png](06-refund-confirmed.png) |
| Disputed deposit with funds locked | 390 × 844 | [07-disputed-deposit.png](07-disputed-deposit.png) |
| Mutual dispute resolution confirmed on chain | 390 × 844 | [08-dispute-resolved.png](08-dispute-resolved.png) |
| Rental provider dashboard | 390 × 844 | [09-mobile-dashboard.png](09-mobile-dashboard.png) |

## Confirmed local transactions

| Workflow | Event | Transaction ID |
| --- | --- | --- |
| Refund | Funding | `e1dbe820ffee9a12337dec4e035c60ab0b00a3251cacb26630a3e1e2cc109239` |
| Refund | Vehicle return | `e230f7f02708a12c369a06aa74ab19abc523cd97fdc4293ed895e1869624efd4` |
| Refund | Settlement | `0d29f7e130329d599c42236c82ac81e2b89b6bf5d632628f5b8bdcf0eb6e3aba` |
| Dispute | Funding | `c4670afd7176f4fc1fd812d58852fc74fdbaa2c7c17ed219361f192fd855e430` |
| Dispute | Dispute opened | `2fee4a180dc142bf4d7ce42e12136aaf7826e4eaa5b979e7fc256e89eca20e6b` |
| Dispute | Mutual resolution | `ef4f31c08a32e9b8a9cfea0c8a10e2d8496552f370743249756bbfdd8f20256f` |

The Yaci indexer verified that each settlement consumed escrow output `#0` from the preceding transaction. Refund output `#0` paid the renter exactly `12,500,000` mock units (12.5 Test USD) and `4,000,000` lovelace. Mutual resolution output `#0` paid the renter exactly `7,500,000` mock units (7.5 Test USD) and `4,000,000` lovelace. The local test chain was removed after validation. Live external CIP-30 signing and Preprod validation remain deferred.
