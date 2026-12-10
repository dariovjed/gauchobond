# GauchoBond core escrow

GauchoBond holds the vehicle security deposit. The rental payment is outside this protocol. A funded output at the escrow script carries an inline datum with the renter and rental provider's full payment addresses, native asset policy ID and name, quantity, and state. The parties must have distinct payment keys. Asset quantities are base units.

| Action | Current state | Required authorization | Result |
| --- | --- | --- | --- |
| Fund | New deposit | Renter signs the funding transaction built by the client | Create a funded output containing the agreed asset quantity and its ADA reserve. |
| Confirm return | Funded | Provider | Carry the full value and the same terms into a returned output. |
| Refund | Returned | Renter and provider on the same transaction body | Pay the entire deposit and reserve to the renter. |
| Open dispute | Funded or returned | Either participant | Carry the full value and terms into a disputed output. |
| Resolve dispute | Disputed | Renter and provider on the same transaction body | Pay the entire deposit and reserve to the renter. |

The current transaction hash and output index identify a deposit. The ledger links each successor to its consumed input. Settlement leaves no continuing escrow state and tags the renter's payout with the consumed output reference. The validator accepts at most one input with its script payment credential per transaction, so separate deposits can progress independently and cannot share a settlement output.

The validator checks the exact native asset and amount, the full recipient address, and preservation of the ADA reserve. Fees and Plutus collateral come from the payer's wallet. ContractsLibrary's credential authorization predicate checks the participant signatures in the transaction.

The funding builder creates the funded datum. State lookup checks the datum and value of the current unspent output. The ledger allows anyone to send an arbitrary output to a script address, including one with an invented state. Follow the transaction lineage from the agreed funding output when confirming a particular rental's state. Unsolicited or malformed outputs can be unspendable, so use the funding builder. Disputed funds remain locked when the parties do not agree. The validator has no timeout, unilateral payout, external arbiter, partial claim, or provider compensation.
