# DEV-005 browser evidence

Native ARM64 Chromium 160.0.8195.19 ran six Playwright tests with one worker. The screenshots show the application on disposable Yaci, with its actual REST API and isolated signer. The page displayed public test addresses and transaction identifiers only.

| View | Viewport | Capture |
| --- | --- | --- |
| Dashboard and active balance summary | 1440 × 900 | [01-dashboard.png](01-dashboard.png) |
| Funded deposit, protected asset and refundable ADA reserve | 1440 × 900 | [03-funded-deposit.png](03-funded-deposit.png) |
| 1/2 signatures, next participant and exact body hash | 1440 × 900 | [05-mutual-signature-pending.png](05-mutual-signature-pending.png) |
| 2/2 signatures in the second browser session | 1440 × 900 | [10-authorization-complete.png](10-authorization-complete.png) |
| Confirmed refund, returned reserve and timeline | 1440 × 900 | [06-refund-confirmed.png](06-refund-confirmed.png) |
| Dispute opened with funds protected | 390 × 844 | [07-disputed-deposit.png](07-disputed-deposit.png) |
| Confirmed dispute resolution and returned reserve | 390 × 844 | [08-dispute-resolved.png](08-dispute-resolved.png) |
| Expired approval with a safe Prepare again action | 1440 × 900 | [11-expired-preparation.png](11-expired-preparation.png) |
| Indexed wallet-held test asset and ADA, and address copy | 360 × 844 | [12-wallet-mobile.png](12-wallet-mobile.png) |
| Rental provider dashboard | 390 × 844 | [09-mobile-dashboard.png](09-mobile-dashboard.png) |
| In-app guide and dispute limitation | 360 × 844 | [13-how-it-works-mobile.png](13-how-it-works-mobile.png) |

## Confirmed local transactions

| Event | Yaci transaction hash |
| --- | --- |
| Refund funding | `8814df05cfee70b2fd7fda746069102abf39e1da27fd21b9761eea72831da777` |
| Vehicle return | `27d67d126cd99e2cc858fd4a1a59ecfa501431f4885d16219c8b429287ddaf3a` |
| Mutual refund | `0a87d1581d321efc75268ae79c4de0f74d5e3a72dab2bc46922798565d8ece85` |
| Dispute funding | `4b73020da7c1787a3fc4bfa97fbe94d40ec59a0ad0ea934a24d2c12392189c0c` |
| Dispute opened | `ee8f00b0b6df5243ef8305327030b9ffbb8ec19df101e91aab6f07ccc2ffcf1b` |
| Mutual dispute resolution | `f278a7511ef1afa7b43e9f87f381b65052e1711e5c6135c6e0ee6cb2926fb031` |

The renter signed the refund in the first browser context. A separate context reopened the private link, fetched the existing 1/2 approval and the identical unsigned CBOR, signed as the rental provider, and explicitly submitted at 2/2. Both contexts opened the confirmed settlement. Yaci verified that the refund spent the return output `#0` and paid the renter exactly **12,500,000 mock units and 4,000,000 lovelace** in output `#0`. The independent dispute resolution spent dispute output `#0` and paid exactly **7,500,000 mock units and 4,000,000 lovelace** to the renter in output `#0`.

The two wallet displays matched provider-indexed asset and ADA amounts. The expired preparation produced a different body with zero approvals. Targeted axe checks, keyboard focus, clipboard copying, and responsive layouts were verified. The previous [DEV-003.1 local run](../browser/README.md) and the [public Preprod deployment](../../../off-chain/PREPROD.md) have separate evidence.

The read-only Preprod browser check opened both accepted deposits through the API proxy. The frontend showed **Cardano Preprod**, the two refunded asset amounts, **4 ADA** returned in each settlement, and confirmed history with the actual times and Preprod explorer links. The demo signer was unavailable in that environment. The check submitted no transactions.
