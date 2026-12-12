# GauchoBond web workspace

Run from the repository root on the dev-personal VM with the existing Node.js, Just, Aiken and Docker setup.

```sh
just demo            # disposable Yaci, REST API, demo signing and web workspace
just web             # browser wallet mode against an independently started API
just test-web        # frontend unit and component tests
just test-demo       # component interaction against real HTTP and Yaci
just test-browser    # real Chromium against the isolated Yaci demo
just build           # includes the production frontend bundle
just test            # full regression, including the local demo suite
```

`just demo` prints the loopback URL, normally `http://127.0.0.1:5173`. It waits for the native ARM64 chain and indexer, creates two disposable identities, and issues `DEV-WEB-MOCK-USD` with six display decimals. Ctrl+C stops the frontend, API and signer and removes the task's Docker cluster. A demo restart creates a fresh chain and asset. `GAUCHOBOND_WEB_PORT` can select another local port for the consolidated demo. Stop any running workspace Vite server before running `just test-demo` or `just test`.

For the one-port SSH walkthrough and the full renter and provider demo, see [Manual inspection](MANUAL-DEMO.md).

## Browser verification on ARM64 Ubuntu

Run `just install-browser` to install the pinned Playwright Chromium headless shell inside the frontend's ignored `node_modules` directory. On the minimal Ubuntu VM, run `just install-browser-runtime` to extract the missing official Ubuntu libraries and Liberation fonts inside `frontend/.browser-runtime` without a system install. This recipe uses the VM's configured free Ubuntu archives. The browser suite loads those libraries and fonts only for its test process.

Run `just test-browser` with the interactive demo stopped. One worker runs the desktop and mobile browser flows on disposable Yaci wallets. Screenshot output goes to `frontend/test-results/browser/screenshots`. The [DEV-005.1 evidence](evidence/dev-005.1/README.md) records participant discovery, both settlement paths, and wallet reconciliation. Earlier [DEV-005 evidence](evidence/dev-005/README.md) and [DEV-003.1 evidence](evidence/browser/README.md) remain available. `just test` runs the regression separately and needs neither the browser binary nor the Ubuntu runtime bundle.

## Walkthrough

1. Use the **Renter** demo role and choose **New deposit**. Add a rental reference and an amount, such as `12.50`. The rental reference stays in this browser. Review the configured test asset, ADA reserve and fees.
2. Sign, submit and wait for **Confirmed on chain**. Open the confirmed deposit to inspect its status and transaction history.
3. Change to **Rental provider**, confirm the vehicle return, sign and submit. Reopen the confirmed deposit from the review.
4. Change to **Renter** and prepare a refund. Sign once and check for **1/2 signatures collected**. Share the private preparation link or code with the provider. In the local demo you can also switch to **Rental provider** inside the same review. Submit when both signatures have been collected. **Settled** appears after the API verifies the chain history, with the refunded asset and returned ADA reserve listed separately.
5. Create a separate deposit, open a dispute from either role, and prepare resolution. Sign as both participants on that resolution before submitting.

The demo selector chooses disposable test identities. The separate loopback signer checks Yaci network magic and uses only plans it created through the actual API for the fixture participants. It resolves a prepared hash to the canonical body and checks the participant, live escrow reference and validity interval before returning a witness. A server-side Vite proxy header restricts access to the signing service. The production bundle has no demo adapter, signing keys, or minting code.

## Browser wallets and configuration

Start the [REST API](../off-chain/API.md), then run `just web`. Vite proxies `/api` to `http://127.0.0.1:3000` by default. `GAUCHOBOND_WEB_API_TARGET` overrides that dev proxy target. A production build expects `/api` to route to the backend on the same origin. `VITE_GAUCHOBOND_API_URL` can select a different API base with an appropriate hosting policy. Frontend environment values are public.

Set `VITE_GAUCHOBOND_NETWORK` to `local` or `preprod` to enforce a frontend network choice. Network labels come from API readiness. Optional asset metadata uses `VITE_GAUCHOBOND_ASSET_UNIT` (policy ID plus hex asset name), `VITE_GAUCHOBOND_ASSET_SYMBOL` and `VITE_GAUCHOBOND_ASSET_DECIMALS`. Metadata applies only when its network and unit match API readiness. Unknown assets display base units. CIP-30 reports the mainnet/testnet class, so participants select the exact test chain in their wallets. Read-only Preprod evidence is documented separately. Live external wallet signing remains deferred.

Each participant opens the same private share link or pastes its sharing code under **Track a deposit → Open preparation**. They connect their own wallet and check the body hash and amounts. The API verifies each signature on that body and shares progress across sessions. It gives browsers signer status only. After the second approval, a participant explicitly selects **Submit transaction**. A link grants access to that preparation and can relay it after both signatures are verified. Share it only with the other participant. The link alone grants no wallet authority. If expiry or changed inputs prevent signing, **Prepare again** checks the chain and requires fresh signatures for the replacement body. The same running API must serve both sessions. API restart clears in-flight preparations, while confirmed deposit history is reconstructed from SQLite and the chain.

Selecting a demo participant or connecting a testnet wallet loads confirmed registered deposits for that exact public address. The first page refreshes every six seconds on local Yaci and every 30 seconds on Preprod, after the initial request. Use **Load older registered deposits** for more pages and **Refresh** to check an individual deposit. The protected balance sums the shown active deposits associated with the address. Without a connected address, it uses the deposits manually tracked in this browser. **Track a deposit** remains available to recover a known funding reference. Labels and manually tracked references stay in browser storage. Another session shows the funding identifier until a local label exists.

The wallet modal shows provider-indexed funds for the displayed payment address. The totals exclude escrow and can include ADA usable for collateral. Reopen it after a confirmed transaction to refresh the holdings. Discovery is limited to the current deployment's registered funding references. Address filtering is public and does not authenticate ownership or enable spending.
