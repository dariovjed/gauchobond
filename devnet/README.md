# Local Yaci devnet

Run these commands from the repository root on a Linux ARM64 Docker host. Use Docker Compose, Python 3, `script` from util-linux, and the scaffold's Node.js, Just, and Aiken versions. For a fresh Docker cache, fetch the exact image used by `compose.yaml`.

```bash
docker pull --platform linux/arm64 docker.io/bloxbean/yaci-cli@sha256:15b54e73f77cbc4725265650244cfa6dc7c8366e51028b9f8e3d21f774b7a597
just test-integration
```

`just test` includes this integration target. It requires a live node, indexed block progression, and the admin endpoint. It then runs the scaffold indexer smoke test and the GiftCard + ContractsLibrary Settings lifecycle with a fresh in-memory signing wallet. The local faucet funds the fixture. The lifecycle deploys Settings, mints and locks a gift card, verifies paused redemption fails, applies unpause, and submits and confirms redemption.

The same target runs the GauchoBond escrow integration suite. It issues a mock native asset, confirms return, exercises refunds and disputed deposits, and checks builder, validator, and ledger rejections. The test output records the local transaction hashes and payout values. The cluster and test assets are disposable.

It also starts the API on a temporary loopback port and uses HTTP, external test wallet signatures, and real Yaci submissions to exercise the refund and dispute flows. For an interactive API, use the printed `INDEXER_URL` and follow the [API startup instructions](../off-chain/API.md).

To start a separate instance for interactive development, run:

```bash
just -f devnet/Justfile dev
```

After the readiness check, export the printed `INDEXER_URL` and `YACI_ADMIN_URL` in a second VM shell before running off-chain commands. Ctrl-C in the first shell stops and removes the instance. The runner leaves the tracked `.env` untouched.

Each run uses an internal bridge with no published ports and writable, temporary cluster storage. The Linux host connects directly to the container's bridge address. The runner starts the documented interactive CLI in a private terminal and removes the dedicated Compose project and volume on exit. It keeps bootstrap output private because it can include generated wallet material.

The files in `config/` come from the [Yaci DevKit v0.12.0 tag](https://github.com/bloxbean/yaci-devkit/tree/v0.12.0/config) and retain the upstream MIT license. The runner mounts writable copies alongside the same tag's ARM64 image.
