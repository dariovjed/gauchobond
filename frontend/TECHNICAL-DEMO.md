# GauchoBond technical demo

## Local Devnet walkthrough

Run `just demo` and open the printed loopback URL in two independent browser sessions. Select **Renter** in one and **Rental provider** in the other. The [manual walkthrough](MANUAL-DEMO.md) has the connection and cleanup instructions.

| Time | What to show |
| --- | --- |
| 0:00–0:25 | Open the dashboard and each participant's wallet. Show the network, public address, wallet asset balance, ADA and the protected amount. [Dashboard](evidence/dev-005/01-dashboard.png) · [Wallet](evidence/dev-005/12-wallet-mobile.png) |
| 0:25–1:20 | As renter, create a deposit for 100 Test USD. Review the 4 ADA reserve and fee, sign and submit. Open the funded deposit and show it appearing automatically in the provider session. The provider confirms the vehicle return, then both sessions show **Returned**. [Funding](evidence/dev-005/03-funded-deposit.png) · [Provider discovery](evidence/dev-005.1/dev0051-provider-discovery.png) |
| 1:20–2:15 | Prepare the refund, collect the first signature and share the private preparation with the other participant. Show the same body hash and the approval count on both screens. Submit after the second signature and open the confirmed refund. Show the refunded asset, reserve and history. Keep the preparation token out of the recording. [Approvals](evidence/dev-005/10-authorization-complete.png) · [Refund](evidence/dev-005/06-refund-confirmed.png) |
| 2:15–3:05 | Use a separate deposit for 50 Test USD. Open a dispute as either participant. Show the locked balance and the two approvals required for resolution, then show the confirmed settlement. [Disputed](evidence/dev-005.1/dev0051-provider-disputed.png) · [Resolved](evidence/dev-005.1/dev0051-provider-resolved.png) |
| 3:05–3:40 | Reopen both wallets and reconcile the refunded asset, ADA reserves and wallet-funded fees. Finish with public Preprod evidence. [Deployment](https://preprod.cexplorer.io/tx/fe09eb52bf3a32eaf04ef29cb516dedd492cd28d60c8261c8aab179d32c63cc4) · [Refund](https://preprod.cexplorer.io/tx/3a12522741b68d12d689dc151e2e9d56828c010640d83d537124a173c6885d7f) · [Resolution](https://preprod.cexplorer.io/tx/df9dda337d50699abe2ab4f6ba53eec12912ad7d4bac83e414d80fb592e4b1ec) |

Allow for indexer confirmation or cut the wait in an optional recording. Use the explorer or the [read-only Preprod workspace](../off-chain/PREPROD.md#track-published-deposits-from-a-fresh-checkout) to show the public evidence. Dedicated programmatic wallets signed the seven published Preprod transactions. Live external CIP-30 signing is deferred.

## Accepted reconciliation

The Product Owner passed 13 of 13 manual acceptance cases in two independent Edge sessions on the same Local Devnet. These values come from that run. Fees in a fresh demo can differ.

| Deposit | Asset returned to renter | ADA reserve returned | Net fees |
| --- | ---: | ---: | ---: |
| Rental-005 | 100 Test USD | 4 ADA | 0.786252 ADA |
| Rental-006 | 50 Test USD | 4 ADA | 0.785243 ADA |
| Total | 150 Test USD | 8 ADA | 1.571495 ADA |

The renter began and ended with 500 Test USD. The provider ended with 0 Test USD. Final wallet ADA balances were 209.154978 for the renter and 209.097378 for the provider. The Product Owner's reconciliation found no unexplained differences. See the [Preprod transaction record](../off-chain/PREPROD.md#confirmed-lifecycle-transactions) for the public payouts and balances.
