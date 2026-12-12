# Inspect GauchoBond from the existing macOS browser

Use SSH local forwarding only where your corporate policy permits it. Use the same SSH destination you already use to access `dev-personal`. The VM cannot determine the alias configured on your Mac.

## Start on the Ubuntu VM

Run these commands in your existing VM session. Leave the demo in the foreground.

```sh
cd /home/dario/projects/gauchobond
export PATH="/home/dario/.local/opt/cardano-toolchain/just/1.59.0:/home/dario/.local/opt/cardano-toolchain/aiken/1.1.24:$PATH"
GAUCHOBOND_NETWORK=local GAUCHOBOND_WEB_PORT=5173 just demo
```

Wait for `Yaci ready` followed by `Local Yaci demo ready at http://127.0.0.1:5173`. From a second VM terminal, confirm API readiness through the frontend proxy.

```sh
curl -fsS http://127.0.0.1:5173/api/ready
```

The response includes `"status":"ready"` and `"network":"local"`. The frontend listens on `127.0.0.1:5173`. The demo runner starts the API and signer on separate, dynamically assigned VM loopback ports. Vite forwards `/api` to the API and `/local-demo` to the signer with its server-side access header. The signer checks the origin and the prepared body. Forward only the single frontend port.

## Open from macOS

In a separate macOS terminal, replace `EXISTING_SSH_DESTINATION` with the SSH destination you already use for this VM. Then run:

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:5173:127.0.0.1:5173 EXISTING_SSH_DESTINATION
```

Open **http://127.0.0.1:5173/** in your existing browser. Use `127.0.0.1` in the URL so the browser origin matches the VM demo's configuration. If port 5173 is occupied, choose the same free port for `GAUCHOBOND_WEB_PORT`, both ports in `-L`, and the browser URL.

## Walk through the escrow

1. Check for **Local Devnet** and **LOCAL DEMO**. Select **Renter**, choose **New deposit**, and enter an example rental label and `12.50`. The amount is denominated in **Test USD**. The review shows the 4 ADA reserve and transaction fee.
2. Select **Sign transaction**, then **Submit transaction**. Wait for **Confirmed on chain**, open the confirmed deposit, and check that its state is **Funded**. The overview shows `12.5 Test USD` in protected funds.
3. Open a separate browser profile or private window on the same loopback workspace and select **Rental provider**. The funded deposit appears after indexing and the next discovery refresh. It uses its funding identifier in the fresh browser. Open it and choose **Confirm return**. Sign and submit. Open the confirmed deposit and check for **Returned** in both sessions. Use **Refresh** on an older or manually tracked detail when needed.
4. Choose **Refund deposit** and sign as **Renter**. At **1/2 signatures collected**, use **Share preparation** and open the private link in a fresh browser profile or private window through the same tunnel. In the review choose **Rental provider**. Verify that the body hash and existing signature match the first session. Sign and submit at **2/2**. Both sessions can open the confirmed deposit. The detail view shows the refunded asset, returned ADA reserve, and confirmed transaction history. You can also switch demo participants inside a single review.
5. Create a separate deposit for `7.50 Test USD`. Open a dispute from either participant. Check that the detail view shows **Disputed** and explains that funds may remain locked. Choose **Resolve dispute**, collect both witnesses in the same review, submit, and open the confirmed settlement.

The role switch selects disposable local test identities. Browser-wallet consent and signing are a separate workflow.

## Product Owner final retest for DEV-005.1

1. In separate renter and provider sessions, fund a deposit and wait for it to appear automatically in the provider's list. Compare the protected amount, then confirm return as provider and check both sessions. Reopen the two wallet modals after funding to compare wallet-held amounts with the value locked and the renter's exact funding fee.
2. Share the refund at 1/2 approvals. Check the identical body hash in the other session, sign, submit, and verify the same settled history and returned reserve in both. Repeat with a separate deposit opened as a dispute. Use **Track deposit** once with an original funding reference as a recovery check.

## Product Owner retest for DEV-005

1. Repeat the cross-session refund above. Check the progression from zero signatures to both signatures and look for **Settled** in both sessions. Copy the original funding reference from **Transaction details** and check that it opens the deposit in another session.
2. Leave a funding or refund review open until its timer expires. Both signing and submission should be disabled. Choose **Prepare again** if the action is still available. Confirm that the new body hash differs and that its signature count starts at zero.
3. Open **Demo renter** and **Demo provider**. Verify the network, public address copy, separate test asset and ADA balances, and wallet-versus-escrow explanation. Then check an active deposit and both settlement types for the correct amounts, ADA reserve, lifecycle timeline, and history.
4. At 360 or 390 px, open **How it works**, a wallet modal, and a review. Check that you can scroll to and use the signing, copy, and close controls. Try a well-formed unknown funding reference such as 64 zeroes followed by `#0` and check for the unknown-deposit message.

## Shut down or restart

Press Ctrl+C in the macOS SSH terminal, then Ctrl+C in the Ubuntu demo terminal. The demo runner stops its Vite, API and signer processes and removes only its Compose project, network, and data volume. To restart, repeat the commands above. A fresh demo has a fresh chain, mock asset, and test identities. Previous demo references belong to the earlier chain.

## Product Owner retest for DEV-005.2

When ready to replace the original diagnostic demo, use Ctrl+C in its Ubuntu terminal. Leave it running if the original local chain still needs investigation. Stop it before updating or launching the corrected build on the same checkout and port.

```sh
cd /home/dario/projects/gauchobond
git pull --ff-only
git log -1 --oneline
export PATH="/home/dario/.local/opt/cardano-toolchain/just/1.59.0:/home/dario/.local/opt/cardano-toolchain/aiken/1.1.24:$PATH"
GAUCHOBOND_NETWORK=local GAUCHOBOND_WEB_PORT=5173 just demo
```

Match the Git revision to the published DEV-005.2 correction. Wait for the printed readiness URL. From a second VM terminal, run `curl -fsSi http://127.0.0.1:5173/api/ready` and check for the `X-GauchoBond-Server-Time` header and the `local` network. Reload both browser windows. Resume **FR-02** with a 100 Test USD deposit and confirm **0/1 signatures**, a live countdown and enabled **Sign transaction**. For **FR-02.1**, let a review expire and select **Prepare again**. Check that the replacement has a new body hash, **0/1 signatures** and enabled signing. Sign and submit the fresh body. Once funding confirms and appears in the provider session, resume **FR-03 through FR-10**.
