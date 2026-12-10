use aiken/collection/list
use aiken/fuzz
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/authorization
use helpers.{mock_output_reference}

pub type State {
  Funded
  Returned
  Disputed
}

pub type Deposit {
  renter: Address,
  provider: Address,
  asset_policy: PolicyId,
  asset_name: AssetName,
  quantity: Int,
  state: State,
}

pub type Action {
  ConfirmReturn
  Refund
  OpenDispute
  ResolveDispute
}

fn protected_value(deposit: Deposit, value: Assets) -> Bool {
  let reserve = assets.lovelace_of(value)
  bytearray.length(deposit.asset_policy) == 28 && bytearray.length(
    deposit.asset_name,
  ) <= 32 && deposit.quantity > 0 && reserve > 0 && value == assets.add(
    assets.from_lovelace(reserve),
    deposit.asset_policy,
    deposit.asset_name,
    deposit.quantity,
  )
}

fn continues(
  tx: Transaction,
  own: Input,
  deposit: Deposit,
  state: State,
) -> Bool {
  let next: Data = Deposit { ..deposit, state }
  expect [_] = list.filter(
    tx.outputs,
    fn(out) {
      out.address == own.output.address && out.value == own.output.value && out.datum == InlineDatum(
        next,
      ) && out.reference_script == None
    },
  )
  True
}

fn returns_deposit(tx: Transaction, own: Input, renter: Address) -> Bool {
  // Binding the payout to the consumed out-ref prevents reuse across deposits.
  let receipt: Data = own.output_reference
  expect [_] = list.filter(
    tx.outputs,
    fn(out) {
      out.address == renter && out.value == own.output.value && out.datum == InlineDatum(
        receipt,
      ) && out.reference_script == None
    },
  )
  True
}

validator escrow {
  spend(
    datum: Option<Deposit>,
    action: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(deposit) = datum
    expect Some(own) = list.find(
      tx.inputs,
      fn(input) { input.output_reference == own_ref },
    )
    let raw: Data = deposit
    expect own.output.datum == InlineDatum(raw)
    expect VerificationKey(renter_key) = deposit.renter.payment_credential
    expect VerificationKey(provider_key) = deposit.provider.payment_credential
    expect renter_key != provider_key
    expect
      bytearray.length(renter_key) == 28 && bytearray.length(provider_key) == 28
    expect protected_value(deposit, own.output.value)
    expect
      assets.quantity_of(tx.mint, deposit.asset_policy, deposit.asset_name) == 0
    // Reject batching at this script payment credential, even across stake parts.
    expect [_] = list.filter(
      tx.inputs,
      fn(input) {
        input.output.address.payment_credential == own.output.address.payment_credential
      },
    )

    let renter = authorization.is_authorized(
      deposit.renter.payment_credential,
      tx.extra_signatories,
      tx.withdrawals,
    )
    let provider = authorization.is_authorized(
      deposit.provider.payment_credential,
      tx.extra_signatories,
      tx.withdrawals,
    )
    when action is {
      ConfirmReturn ->
        deposit.state == Funded && provider && continues(
          tx,
          own,
          deposit,
          Returned,
        )
      Refund ->
        deposit.state == Returned && renter && provider && returns_deposit(
          tx,
          own,
          deposit.renter,
        )
      OpenDispute ->
        deposit.state != Disputed && ( renter || provider ) && continues(
          tx,
          own,
          deposit,
          Disputed,
        )
      ResolveDispute ->
        deposit.state == Disputed && renter && provider && returns_deposit(
          tx,
          own,
          deposit.renter,
        )
    }
  }

  else(_) {
    fail
  }
}

const renter_key = #"11111111111111111111111111111111111111111111111111111111"

const provider_key = #"22222222222222222222222222222222222222222222222222222222"

const outsider_key = #"33333333333333333333333333333333333333333333333333333333"

const policy = #"44444444444444444444444444444444444444444444444444444444"

const other_policy = #"55555555555555555555555555555555555555555555555555555555"

const script_hash = #"66666666666666666666666666666666666666666666666666666666"

fn fixture(state: State, quantity: Int) -> Deposit {
  Deposit {
    renter: address.from_verification_key(renter_key),
    provider: address.from_verification_key(provider_key),
    asset_policy: policy,
    asset_name: "MockUSD",
    quantity,
    state,
  }
}

fn locked(deposit: Deposit, index: Int) -> Input {
  let data: Data = deposit
  Input {
    output_reference: mock_output_reference(index),
    output: Output {
      address: address.from_script(script_hash),
      value: assets.add(
        assets.from_lovelace(3_000_000),
        deposit.asset_policy,
        deposit.asset_name,
        deposit.quantity,
      ),
      datum: InlineDatum(data),
      reference_script: None,
    },
  }
}

fn successor(own: Input, deposit: Deposit, state: State) -> Output {
  let data: Data = Deposit { ..deposit, state }
  Output { ..own.output, datum: InlineDatum(data) }
}

fn payout(own: Input, recipient: Address) -> Output {
  let receipt: Data = own.output_reference
  Output { ..own.output, address: recipient, datum: InlineDatum(receipt) }
}

fn exercise(
  deposit: Deposit,
  action: Action,
  own: Input,
  outputs: List<Output>,
  keys: List<ByteArray>,
) -> Bool {
  escrow.spend(
    Some(deposit),
    action,
    own.output_reference,
    Transaction {
      ..placeholder,
      inputs: [own],
      outputs,
      extra_signatories: keys,
    },
  )
}

test funded_value_is_exact() {
  let deposit = fixture(Funded, 700)
  protected_value(deposit, locked(deposit, 0).output.value)
}

test provider_confirms_return() {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    ConfirmReturn,
    own,
    [successor(own, deposit, Returned)],
    [provider_key],
  )
}

test mutual_refund_pays_renter() {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    Refund,
    own,
    [payout(own, deposit.renter)],
    [renter_key, provider_key],
  )
}

test either_party_can_open_dispute() {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  let outputs = [successor(own, deposit, Disputed)]
  exercise(deposit, OpenDispute, own, outputs, [renter_key]) && exercise(
    deposit,
    OpenDispute,
    own,
    outputs,
    [provider_key],
  )
}

test returned_deposit_can_be_disputed() {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 1)
  exercise(
    deposit,
    OpenDispute,
    own,
    [successor(own, deposit, Disputed)],
    [provider_key],
  )
}

test both_parties_can_resolve_dispute() {
  let deposit = fixture(Disputed, 700)
  let own = locked(deposit, 1)
  exercise(
    deposit,
    ResolveDispute,
    own,
    [payout(own, deposit.renter)],
    [renter_key, provider_key],
  )
}

test renter_cannot_confirm_return() fail {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    ConfirmReturn,
    own,
    [successor(own, deposit, Returned)],
    [renter_key],
  )
}

test outsider_cannot_open_dispute() fail {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    OpenDispute,
    own,
    [successor(own, deposit, Disputed)],
    [outsider_key],
  )
}

test refund_requires_both_keys() fail {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  exercise(deposit, Refund, own, [payout(own, deposit.renter)], [provider_key])
}

test funded_deposit_cannot_skip_return() fail {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    Refund,
    own,
    [payout(own, deposit.renter)],
    [renter_key, provider_key],
  )
}

test disputed_deposit_requires_resolution_redeemer() fail {
  let deposit = fixture(Disputed, 700)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    Refund,
    own,
    [payout(own, deposit.renter)],
    [renter_key, provider_key],
  )
}

test unilateral_dispute_resolution_fails() fail {
  let deposit = fixture(Disputed, 700)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    ResolveDispute,
    own,
    [payout(own, deposit.renter)],
    [renter_key, outsider_key],
  )
}

test different_asset_policy_cannot_back_deposit() fail {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  let value = assets.from_lovelace(3_000_000)
    |> assets.add(other_policy, deposit.asset_name, deposit.quantity)
  let wrong_input = Input { ..own, output: Output { ..own.output, value } }
  exercise(
    deposit,
    ConfirmReturn,
    wrong_input,
    [successor(wrong_input, deposit, Returned)],
    [provider_key],
  )
}

test different_asset_name_cannot_back_deposit() fail {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  let value = assets.from_lovelace(3_000_000)
    |> assets.add(policy, "WrongName", deposit.quantity)
  let wrong_input = Input { ..own, output: Output { ..own.output, value } }
  exercise(
    deposit,
    ConfirmReturn,
    wrong_input,
    [successor(wrong_input, deposit, Returned)],
    [provider_key],
  )
}

test transition_cannot_reduce_asset_quantity() fail {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  let next = successor(own, deposit, Returned)
  let value = assets.add(next.value, policy, deposit.asset_name, -1)
  exercise(
    deposit,
    ConfirmReturn,
    own,
    [Output { ..next, value }],
    [provider_key],
  )
}

test refund_cannot_reduce_ada_reserve() fail {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  let refund = payout(own, deposit.renter)
  let value = assets.add(refund.value, #"", #"", -1)
  exercise(
    deposit,
    Refund,
    own,
    [Output { ..refund, value }],
    [renter_key, provider_key],
  )
}

test refund_cannot_change_renter_stake_credential() fail {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  let recipient = Address {
    ..deposit.renter,
    stake_credential: Some(Inline(VerificationKey(outsider_key))),
  }
  exercise(
    deposit,
    Refund,
    own,
    [payout(own, recipient)],
    [renter_key, provider_key],
  )
}

test settlement_receipt_cannot_name_another_deposit() fail {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  let other = locked(deposit, 1)
  exercise(
    deposit,
    Refund,
    own,
    [payout(other, deposit.renter)],
    [renter_key, provider_key],
  )
}

test two_escrows_cannot_reuse_one_output() fail {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  let other = locked(deposit, 1)
  let staked = Address {
    ..other.output.address,
    stake_credential: Some(Inline(VerificationKey(outsider_key))),
  }
  let other = Input {
    ..other,
    output: Output { ..other.output, address: staked },
  }
  escrow.spend(
    Some(deposit),
    Refund,
    own.output_reference,
    Transaction {
      ..placeholder,
      inputs: [own, other],
      outputs: [payout(own, deposit.renter)],
      extra_signatories: [renter_key, provider_key],
    },
  )
}

test continuation_cannot_change_immutable_terms() fail {
  let deposit = fixture(Funded, 700)
  let own = locked(deposit, 0)
  let changed = Deposit {
    ..deposit,
    renter: address.from_verification_key(outsider_key),
  }
  exercise(
    deposit,
    ConfirmReturn,
    own,
    [successor(own, changed, Returned)],
    [provider_key],
  )
}

test missing_inline_datum_is_rejected() fail {
  let deposit = fixture(Returned, 700)
  let own = locked(deposit, 0)
  let own = Input { ..own, output: Output { ..own.output, datum: NoDatum } }
  exercise(
    deposit,
    Refund,
    own,
    [payout(own, deposit.renter)],
    [renter_key, provider_key],
  )
}

test one_key_cannot_fill_both_roles() fail {
  let deposit = fixture(Returned, 700)
  let deposit = Deposit { ..deposit, provider: deposit.renter }
  let own = locked(deposit, 0)
  exercise(deposit, Refund, own, [payout(own, deposit.renter)], [renter_key])
}

test full_refund_conserves_random_amounts(
  quantity via fuzz.int_between(1, 1_000_000_000),
) {
  let deposit = fixture(Returned, quantity)
  let own = locked(deposit, 0)
  exercise(
    deposit,
    Refund,
    own,
    [payout(own, deposit.renter)],
    [renter_key, provider_key],
  )
}

test short_funding_is_never_a_valid_deposit(
  quantity via fuzz.int_between(1, 1_000_000_000),
) {
  let deposit = fixture(Funded, quantity)
  let short = assets.from_lovelace(3_000_000)
    |> assets.add(policy, deposit.asset_name, quantity - 1)
  !protected_value(deposit, short)
}
