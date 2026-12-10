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
3. Open the deposit, switch to **Rental provider**, and choose **Confirm return**. Sign and submit. Open the confirmed deposit and check for **Returned**.
4. Choose **Refund deposit**. Inside the same review, sign as **Renter**, switch to **Rental provider**, and sign again. Submit after both rows show **Witness collected**. The detail view shows **Settled** once the API observes the refund on chain. Open **Transaction details** or review the **Transaction history** to inspect the original deposit and settlement.
5. Create a separate deposit for `7.50 Test USD`. Open a dispute from either participant. Check that the detail view shows **Disputed** and explains that funds may remain locked. Choose **Resolve dispute**, collect both witnesses in the same review, submit, and open the confirmed settlement.

The role switch selects disposable local test identities. Browser-wallet consent and signing are a separate workflow.

## Shut down or restart

Press Ctrl+C in the macOS SSH terminal, then Ctrl+C in the Ubuntu demo terminal. The demo runner stops its Vite, API and signer processes and removes only its Compose project, network, and data volume. To restart, repeat the commands above. A fresh demo has a fresh chain, mock asset, and test identities. Previous demo references belong to the earlier chain.
