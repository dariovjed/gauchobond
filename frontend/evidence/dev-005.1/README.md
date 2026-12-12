# DEV-005.1 evidence

## Reproduction and discovery

On the accepted build, the renter funded 100 Test USD in Chromium at `6cb98b3d54be2360ad53c98e9f4aaa411443be9d927ceda9d626379b2c5689b2#0`. The renter dashboard showed the deposit and the independent provider context showed 0 Test USD with empty browser storage. Direct API lookup in the provider context returned the same funding reference as funded. The deposit list depended on each browser's saved references. SQLite already held the original reference and validity deadline.

The corrected provider context discovered the funded deposit with empty storage and no manually entered reference. It displayed the default deposit name and funding identifier. The renter's local rental label remained absent from the provider context. The API selects registered candidates from the current chain and asset namespace and matches the exact public address from confirmed funding terms. Provider or renter actions continue to require the existing transaction authorization.

| Local Yaci capture | Screenshot |
| --- | --- |
| Fresh provider dashboard discovers the funded deposit | [Provider discovery](dev0051-provider-discovery.png) |
| Renter sees the provider-confirmed return | [Vehicle returned](04-vehicle-returned.png) |
| Provider sees the protected dispute and mutual-resolution requirement | [Disputed](dev0051-provider-disputed.png) |
| Provider sees the confirmed resolution and history | [Dispute resolved](dev0051-provider-resolved.png) |

## Refund financial reconciliation

Wallet values were independently summed from confirmed Yaci UTxOs and compared with the browser wallet modals. Protected amounts were checked in both sessions. Values in this table use Test USD and local test ADA.

| Stage | Renter Test USD | Renter ADA | Provider Test USD | Provider ADA | Protected asset | Reserve in escrow |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Before funding | 500 | 209.823851 | 0 | 210.000000 | 0 | 0 ADA |
| Funding confirmed | 400 | 205.638770 | 0 | 210.000000 | 100 | 4 ADA |
| Return confirmed | 400 | 205.638770 | 0 | 209.698713 | 100 | 4 ADA |
| Refund confirmed | 500 | 209.338885 | 0 | 209.698713 | 0 | 0 ADA |

The funding fee was **0.185081 ADA** from the renter, the return fee **0.301287 ADA** from the rental provider, and the refund fee **0.299885 ADA** from the renter. Indexed inputs and fees agreed with the prepared bodies. The observed renter balance after funding equaled the calculation `209.823851 − 4 − 0.185081 = 205.638770 ADA`. The renter recovered **100 Test USD and 4 ADA** in refund output `#0`. Neither participant lost collateral in the valid transactions. Wallet funds and escrow amounts reconciled separately.

## Confirmed local transactions

| Step | Local Yaci transaction |
| --- | --- |
| Refund funded | `f1c5e63e3a50a7b0183d2cc647af67dec58f11ee314ccb76b093e6578066916a` |
| Vehicle return | `412d28d2695a56e2bf6ea5a10b899b9c87ddcd3336b663d399e995f59012a811` |
| Mutual refund | `ceaea4da6695a7e7d366177f99237b12242ab6d01df41075d1779c3ce5bcb71e` |
| Dispute funded | `89c5a3b6db2762166a6ea7a9087fcb8f2e7bbb8a9120a78ebfd62481e8938194` |
| Dispute opened | `1deda2e1a2bd61c6abf7e8547495b917ca1cd3ff0bd4c74aa16fecaf4f2e3728` |
| Mutual dispute resolution | `edb44df5c67013dc33aa80e3025260bf169abaaad2436a602649196e55cdb985` |

In each workflow the second context recovered the first approval and the byte-identical unsigned body. Both contexts showed 2/2 approvals before relay and the same settled history after confirmation. The browser and Yaci checks verified the refund and the independent dispute payouts against the consumed escrow outputs. The disputed output kept **7,500,000 base units and 4,000,000 lovelace** locked until both witnesses were collected. A unilateral submission was rejected, and the final resolution returned those exact amounts to the renter. Manual tracking with the original funding reference was exercised after automatic discovery.

## Read-only Preprod verification

A temporary copy of the accepted SQLite registry contained both existing Preprod funding references. The endpoint returned both settled deposits for each registered public participant address. Chromium independently opened both by their funding references and verified the amounts, three-event histories, confirmation times, and explorer links with demo signing disabled. The live reference output and all seven accepted Preprod transactions remain in the [Preprod deployment evidence](../../../off-chain/PREPROD.md). This check submitted no public transactions.
