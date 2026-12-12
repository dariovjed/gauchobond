import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { DepositView, Preparation } from "../../off-chain/src/api/contracts.js";
import { formatAmount } from "../src/model.js";

const site = process.env.DEV003_WEB_URL!;
const indexer = process.env.INDEXER_URL;
if (!indexer || !/^http:\/\/172\.(?:1[6-9]|2[0-9]|3[01])\.[0-9]+\.[0-9]+:8080\/api\/v1\/$/.test(indexer)) {
  throw new Error("Browser validation requires the disposable Yaci indexer URL.");
}

const addressPath = (id: string) => `/api/v1/deposits/${encodeURIComponent(id)}`;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const modal = (page: Page) => page.getByRole("dialog");
const modalButton = (page: Page, name: string) => modal(page).getByRole("button", { name, exact: true });
const readyTimeout = { timeout: 45_000 };

async function screenshot(page: Page, info: TestInfo, name: string) {
  const location = resolve(info.project.outputDir, "screenshots", `${name}.png`);
  await mkdir(dirname(location), { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: location, animations: "disabled" });
}

async function checkA11y(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }))).toEqual([]);
}

async function layout(page: Page) {
  expect(await page.evaluate(() => ({ visibleWidth: document.documentElement.clientWidth, actual: document.documentElement.scrollWidth }))).toEqual({
    visibleWidth: page.viewportSize()!.width, actual: page.viewportSize()!.width,
  });
}

function collectRuntime(page: Page) {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(`exception: ${error.message}`));
  page.on("console", (log) => {
    if (log.type() === "error" || log.type() === "warning") failures.push(`${log.type()}: ${log.text()}`);
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.origin !== site) failures.push(`external request: ${url.origin}`);
  });
  page.on("requestfailed", (request) => failures.push(`network failure: ${new URL(request.url()).pathname}`));
  page.on("response", (response) => {
    if (response.status() >= 400) failures.push(`HTTP ${response.status()}: ${new URL(response.url()).pathname}`);
  });
  return failures;
}

async function start(page: Page) {
  const response = await page.request.get("/api/ready");
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ network: "local", status: "ready" });
  await page.goto("/");
  await expect(button(page, "Demo renter")).toBeVisible(readyTimeout);
  await expect(page.getByText("LOCAL DEMO", { exact: true })).toBeVisible();
  await expect(page.locator(".network")).toHaveText("Local Devnet");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await page.evaluate(() => Array.from(document.fonts).some((font) => font.family === "Inter" && font.status === "loaded"))).toBe(true);
  await layout(page);
}

async function prepareFunding(page: Page, rental: string, amount: string) {
  await modal(page).getByLabel("Rental reference", { exact: false }).fill(rental);
  await modal(page).getByLabel("Deposit amount", { exact: false }).fill(amount);
  return prepare(page, "Review deposit", "Fund deposit");
}

async function prepare(page: Page, action: string, heading = action) {
  const scope = action === "Review deposit" ? modal(page) : page;
  const request = page.waitForResponse((response) => response.request().method() === "POST" &&
    (/\/local-demo\/(fund|prepare)$/.test(new URL(response.url()).pathname)));
  await scope.getByRole("button", { name: action, exact: true }).click();
  const response = await request;
  expect(response.status()).toBe(200);
  await expect(modal(page).getByRole("heading", { name: heading, exact: true })).toBeVisible();
  return await response.json() as Preparation;
}

async function sign(page: Page, draft: Preparation, role: "renter" | "provider") {
  const response = page.waitForResponse((item) => item.url() === `${site}/local-demo/sign` && item.request().method() === "POST");
  await modalButton(page, "Sign transaction").click();
  const result = await response;
  expect(result.request().postDataJSON()).toEqual({ bodyHash: draft.bodyHash, role, authorization: access(draft) });
  expect(result.ok()).toBe(true);
  return (await result.json() as { witnessSet: string }).witnessSet;
}

function access(draft: Preparation) {
  return { depositId: draft.depositId, token: draft.authorizationToken! };
}

async function submit(page: Page, draft: Preparation, witnessSets: string[]) {
  const submitted = page.waitForResponse((item) => item.url() === `${site}/api/v1/transactions/submit` && item.request().method() === "POST");
  await modalButton(page, "Submit transaction").click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  expect(witnessSets).toHaveLength(draft.requiredSigners.length);
  expect(response.request().postDataJSON()).toEqual({ bodyHash: draft.bodyHash, authorization: access(draft) });
  await expect(modal(page).getByRole("status").filter({ hasText: /Checking transaction confirmation|Awaiting confirmation|awaiting confirmation/ })).toBeVisible();
  await expect(modal(page).getByText("Confirmed on chain", { exact: true })).toBeVisible(readyTimeout);
  console.info(`DEV003.1 ${draft.operation} ${draft.bodyHash}`);
}

async function openConfirmed(page: Page, draft: Preparation, state: string) {
  await modalButton(page, "View confirmed deposit").click();
  await expect(page.locator(".detail .state")).toHaveText(state, readyTimeout);
  const response = await page.request.get(addressPath(draft.depositId));
  expect(response.status()).toBe(200);
  return await response.json() as DepositView;
}

async function rejectSingleWitness(page: Page, draft: Preparation, witness: string) {
  await expect(modalButton(page, "Submit transaction")).toBeDisabled();
  const response = await page.request.post("/api/v1/transactions/submit", { data: { bodyHash: draft.bodyHash, witnessSets: [witness] } });
  expect(response.status()).toBe(422);
  expect(await response.json()).toMatchObject({ error: { code: "MISSING_SIGNATURES" } });
}

async function assertEscrowOutput(page: Page, ref: string, amount: string, scriptAddress: string, unit: string) {
  const response = await page.request.get(`${indexer}addresses/${encodeURIComponent(scriptAddress)}/utxos?count=100`);
  expect(response.ok()).toBe(true);
  const outputs = await response.json() as { tx_hash: string; output_index: number; amount: { unit: string; quantity: string }[] }[];
  const escrow = outputs.find((item) => `${item.tx_hash}#${item.output_index}` === ref);
  expect(escrow?.amount).toHaveLength(2);
  expect(escrow?.amount).toEqual(expect.arrayContaining([{ unit, quantity: amount }, { unit: "lovelace", quantity: "4000000" }]));
}

async function assertPayout(page: Page, draft: Preparation, deposit: DepositView, released: string, scriptAddress: string) {
  const response = await page.request.get(`${indexer}txs/${draft.bodyHash}`);
  expect(response.ok()).toBe(true);
  const tx = await response.json();
  const output = tx.outputs.find(({ output_index }: { output_index: number }) => `${draft.bodyHash}#${output_index}` === draft.expectedOutputRef);
  expect(output.address).toBe(draft.terms.renter);
  expect(output.amount).toHaveLength(2);
  const unit = draft.terms.asset.policyId + draft.terms.asset.assetName;
  expect(output.amount).toEqual(expect.arrayContaining([
    expect.objectContaining({ unit, quantity: released }), expect.objectContaining({ unit: "lovelace", quantity: "4000000" }),
  ]));
  expect(tx.inputs.some(({ tx_hash, output_index }: { tx_hash: string; output_index: number }) => `${tx_hash}#${output_index}` === draft.currentRef)).toBe(true);
  const live = await page.request.get(`${indexer}addresses/${encodeURIComponent(scriptAddress)}/utxos?count=100`);
  expect(live.ok()).toBe(true);
  expect((await live.json()).some(({ tx_hash, output_index }: { tx_hash: string; output_index: number }) => `${tx_hash}#${output_index}` === draft.currentRef)).toBe(false);
  expect(deposit).toMatchObject({ state: "settled", currentRef: null, settlementRef: draft.expectedOutputRef });
  console.info(`DEV003.1 payout ${draft.expectedOutputRef} ${released} mock units + 4000000 lovelace; spent ${draft.currentRef}`);
}

async function scriptAddress(page: Page, draft: Preparation) {
  const response = await page.request.get(`${indexer}txs/${draft.bodyHash}`);
  expect(response.ok()).toBe(true);
  const { outputs } = await response.json();
  const index = Number(draft.expectedOutputRef.split("#")[1]);
  const destination = outputs.find((item: { output_index: number }) => item.output_index === index);
  expect(destination?.address).toMatch(/^addr_test1w/);
  return destination.address as string;
}

async function safeStorage(page: Page) {
  const entries = await page.evaluate(() => ({
    persistent: Object.entries(localStorage), session: Object.entries(sessionStorage),
  }));
  expect(entries.session).toEqual([]);
  for (const [key, value] of entries.persistent) {
    expect(key).toMatch(/^gauchobond:local:[0-9a-f]+$/);
    for (const record of JSON.parse(value)) {
      expect(Object.keys(record).sort()).toEqual(["id", "label"]);
      expect(record.id).toMatch(/^[0-9a-f]{64}#[0-9]+$/);
    }
  }
}

async function compareViews(renter: Page, provider: Page, id: string, state: string, ref: string | null) {
  const expectedText = state[0].toUpperCase() + state.slice(1);
  for (const page of [renter, provider]) await expect(page.locator(".detail .state")).toHaveText(expectedText, readyTimeout);
  const snapshots = await Promise.all([renter, provider].map(async page => {
    const read = await page.request.get(addressPath(id));
    expect(read.ok()).toBe(true);
    const deposit = await read.json() as DepositView;
    expect(deposit).toMatchObject({ id, state, currentRef: ref });
    await expect(page.locator(".history-list code")).toHaveText(deposit.history.map(step => step.transactionHash));
    const details = page.locator(".detail .technical");
    if (await details.getAttribute("open") === null) await details.locator("summary").click();
    const field = (label: string) => details.getByText(label, { exact: true }).locator("xpath=following-sibling::dd[1]");
    await expect(field("Original funding reference")).toHaveText(id);
    await expect(field("Current escrow UTxO")).toHaveText(ref ?? "None");
    if (deposit.settlementRef) await expect(field("Settlement output")).toHaveText(deposit.settlementRef);
    await details.locator("summary").click();
    return deposit;
  }));
  expect(snapshots[1]).toEqual(snapshots[0]);
  return snapshots[0];
}

async function discover(page: Page, draft: Preparation) {
  const short = `${draft.depositId.slice(0, 12)}…${draft.depositId.slice(-8)}`;
  await expect(button(page, `View deposit ${short}`)).toBeVisible(readyTimeout);
  expect(await page.evaluate(() => Object.keys(localStorage).length)).toBe(0);
  await expect(page.getByText("DEMO-REFUND", { exact: true })).toHaveCount(0);
  await expect(page.getByText("DEMO-DISPUTE", { exact: true })).toHaveCount(0);
  return button(page, `View deposit ${short}`);
}

type Holdings = { asset: bigint; ada: bigint };
async function wallet(page: Page, role: "renter" | "provider", address: string, unit: string): Promise<Holdings> {
  const read = await page.request.get(`${indexer}addresses/${address}/utxos?count=100`);
  expect(read.ok()).toBe(true);
  const outputs = await read.json() as { amount: { unit: string; quantity: string | number }[] }[];
  const sum = (unit: string) => outputs.flatMap(({ amount }) => amount).filter(item => item.unit === unit)
    .reduce((total, { quantity }) => total + BigInt(quantity), 0n);
  const balances = { asset: sum(unit), ada: sum("lovelace") };
  await button(page, `Demo ${role}`).click();
  await expect(modal(page).locator(".wallet-balances > div").nth(0).locator("dd")).toHaveText(`${formatAmount(String(balances.asset), 6)} Test USD`);
  await expect(modal(page).locator(".wallet-balances > div").nth(1).locator("dd")).toHaveText(`${formatAmount(String(balances.ada), 6)} ADA`);
  await modalButton(page, "Close dialog").click();
  return balances;
}

async function pairBalances(renterPage: Page, providerPage: Page, terms: Preparation["terms"], stage: string) {
  const unit = terms.asset.policyId + terms.asset.assetName;
  const [renter, provider] = await Promise.all([wallet(renterPage, "renter", terms.renter, unit), wallet(providerPage, "provider", terms.provider, unit)]);
  console.info("DEV005.1 WALLET", JSON.stringify({ stage, renter, provider }, (_, value) => typeof value === "bigint" ? value.toString() : value));
  return { renter, provider };
}

async function chainFee(page: Page, draft: Preparation, payer: "renter" | "provider") {
  const response = await page.request.get(`${indexer}txs/${draft.bodyHash}`);
  expect(response.ok()).toBe(true);
  const observed = await response.json();
  expect(observed.invalid).toBe(false);
  expect(draft.payer).toBe(draft.terms[payer]);
  const paying = observed.inputs.filter((input: { tx_hash: string; output_index: number }) => `${input.tx_hash}#${input.output_index}` !== draft.currentRef);
  expect(paying.length).toBeGreaterThan(0);
  expect(paying.every((input: { address: string }) => input.address === draft.payer)).toBe(true);
  const fee = BigInt(observed.fees);
  expect(fee).toBe(BigInt(draft.feeLovelace));
  console.info("DEV005.1 FEE", JSON.stringify({ operation: draft.operation, hash: draft.bodyHash, payer, lovelace: String(fee), successful: true }));
  return fee;
}

async function recoverIn(other: Page, first: Page, draft: Preparation) {
  await modalButton(first, "Share preparation").click();
  const link = await modal(first).getByLabel("Shared value").inputValue();
  expect(new URL(link).searchParams.get("prepare")).toBe(draft.bodyHash);
  const scoped = other.waitForResponse((response) => response.url().endsWith(`/${draft.bodyHash}/authorization`) && response.ok());
  await other.goto(link);
  const recovered = await (await scoped).json();
  expect(recovered.preparation.unsignedCbor === draft.unsignedCbor).toBe(true);
  expect(recovered.preparation.depositId).toBe(draft.depositId);
  expect(recovered.preparation.authorizationToken).toBeUndefined();
  expect(recovered.signedKeys).toHaveLength(1);
  await expect(modal(other).getByText("1/2 signatures collected")).toBeVisible();
  await expect(modal(other).getByText("Next approval: Rental provider.")).toBeVisible();
  await modalButton(other, "Rental provider").click();
  return link;
}

test("a browser six minutes ahead funds 100 Test USD and settles the exact cross-session refund", async ({ page, browser }, info) => {
  const failures = collectRuntime(page);
  const context = await browser.newContext({ baseURL: site, viewport: { width: 1440, height: 900 } });
  const providerPage = await context.newPage();
  const otherFailures = collectRuntime(providerPage);
  try {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.clock.setFixedTime(new Date(Date.now() + 360_000));
    await Promise.all([start(page), start(providerPage)]);
    await button(providerPage, "Rental provider").click();
    await expect(providerPage.getByRole("heading", { name: "No deposits yet" })).toBeVisible();
    console.info(`DEV003.1 browser ${browser.version()} (${process.arch}); viewport 1440 × 900`);
    await expect(page.getByRole("heading", { name: "No deposits yet" })).toBeVisible();
    await screenshot(page, info, "01-dashboard");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: /GauchoBond/ })).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.matches(":focus-visible"))).toBe(true);
    await checkA11y(page);
    await button(page, "Activity").click();
    await expect(page.getByRole("heading", { name: "Activity", exact: true })).toBeVisible();
    await button(page, "Overview").click();
    const { renter, provider } = await (await page.request.get("/local-demo/participants")).json();
    const { asset } = await (await page.request.get("/api/ready")).json();
    const before = await pairBalances(page, providerPage, { renter: renter.address, provider: provider.address, asset, quantity: "100000000", reserveLovelace: "4000000" }, "before-funding");
    for (const tab of [page, providerPage]) await expect(tab.locator(".stats").getByText("0 Test USD", { exact: true })).toBeVisible();
    await button(page, "New deposit").click();
    await modal(page).getByLabel("Rental reference", { exact: false }).fill("DEMO-REFUND");
    await modal(page).getByLabel("Deposit amount", { exact: false }).fill("100");
    await screenshot(page, info, "02-create-deposit");
    await modal(page).getByLabel("Deposit amount", { exact: false }).fill("0");
    await modalButton(page, "Review deposit").click();
    await expect(modal(page).getByRole("alert")).toContainText("Enter an amount within");
    await modal(page).getByLabel("Deposit amount", { exact: false }).fill("100");
    await checkA11y(page);
    const fund = await prepare(page, "Review deposit", "Fund deposit");
    expect(await page.evaluate(() => Date.now())).toBeGreaterThan(Date.parse(fund.expiresAt));
    await expect(modal(page).getByText("0/1 signatures collected")).toBeVisible();
    await expect(modal(page).getByRole("timer")).toHaveText(/^[45]:[0-5][0-9]$/);
    await expect(modalButton(page, "Sign transaction")).toBeEnabled();
    console.info(`DEV005.2 FRESH ${fund.bodyHash} ${await modal(page).getByRole("timer").textContent()} 0/1 sign enabled with browser UTC beyond server expiry`);
    await submit(page, fund, [await sign(page, fund, "renter")]);
    const funded = await openConfirmed(page, fund, "Funded");
    expect(funded.terms?.quantity).toBe("100000000");
    await expect(button(page, "Confirm return")).toHaveCount(0);
    const wrongRole = await page.request.post(`${addressPath(fund.depositId)}/return/prepare`, { data: { payer: fund.terms.renter, currentRef: funded.currentRef } });
    expect(wrongRole.status()).toBe(400);
    await screenshot(page, info, "03-funded-deposit");
    const escrow = await scriptAddress(page, fund);
    await assertEscrowOutput(page, funded.currentRef!, "100000000", escrow, fund.terms.asset.policyId + fund.terms.asset.assetName);

    const providerRow = await discover(providerPage, fund);
    await expect(providerPage.locator(".stats").getByText("100 Test USD", { exact: true })).toBeVisible();
    await button(page, "Overview").click();
    await expect(page.locator(".stats").getByText("100 Test USD", { exact: true })).toBeVisible();
    await screenshot(providerPage, info, "dev0051-provider-discovery");
    await providerRow.click();
    await button(page, "View DEMO-REFUND").click();
    await compareViews(page, providerPage, fund.depositId, "funded", fund.depositId);
    await expect(page.getByText(/Awaiting rental provider confirmation/)).toBeVisible();
    await expect(button(providerPage, "Confirm return")).toBeEnabled();
    const fundingFee = await chainFee(page, fund, "renter");
    const afterFunding = await pairBalances(page, providerPage, fund.terms, "after-funding");
    expect(afterFunding.renter).toEqual({ asset: before.renter.asset - 100_000_000n, ada: before.renter.ada - 4_000_000n - fundingFee });
    expect(afterFunding.provider).toEqual(before.provider);

    const returned = await prepare(providerPage, "Confirm return");
    await submit(providerPage, returned, [await sign(providerPage, returned, "provider")]);
    await openConfirmed(providerPage, returned, "Returned");
    const returnedState = await compareViews(page, providerPage, fund.depositId, "returned", returned.expectedOutputRef);
    const returnFee = await chainFee(providerPage, returned, "provider");
    const afterReturn = await pairBalances(page, providerPage, fund.terms, "after-return");
    expect(afterReturn.renter).toEqual(afterFunding.renter);
    expect(afterReturn.provider).toEqual({ asset: afterFunding.provider.asset, ada: afterFunding.provider.ada - returnFee });
    await expect(button(page, "Refund deposit")).toBeEnabled();
    await expect(button(providerPage, "Refund deposit")).toBeEnabled();
    await screenshot(page, info, "04-vehicle-returned");
    const stale = await page.request.post(`${addressPath(fund.depositId)}/refund/prepare`, { data: { payer: fund.terms.renter, currentRef: funded.currentRef } });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "STALE_PLAN" } });

    const refund = await prepare(page, "Refund deposit");
    expect(refund.currentRef).toBe(returnedState.currentRef);
    await expect(modal(page).getByText("0/2 signatures collected")).toBeVisible();
    const renterWitness = await sign(page, refund, "renter");
    await expect(modal(page).getByText("Witness collected")).toHaveCount(1);
    await rejectSingleWitness(page, refund, renterWitness);
    await screenshot(page, info, "05-mutual-signature-pending");
    await checkA11y(page);
    const link = await recoverIn(providerPage, page, refund);
    expect((await page.evaluate(() => navigator.clipboard.readText())) === link).toBe(true);
    const witnesses = [renterWitness, await sign(providerPage, refund, "provider")];
    await expect(modal(providerPage).getByText("2/2 signatures collected")).toBeVisible();
    await expect(modal(page).getByText("2/2 signatures collected")).toBeVisible(readyTimeout);
    await screenshot(providerPage, info, "10-authorization-complete");
    await submit(providerPage, refund, witnesses);
    await openConfirmed(providerPage, refund, "Settled");
    await expect(modal(page).getByText("Confirmed on chain", { exact: true })).toBeVisible(readyTimeout);
    await page.clock.install();
    await page.clock.fastForward(310_000);
    await expect(modal(page).getByRole("timer")).toHaveCount(0);
    await expect(modal(page).getByText(/This preparation expired/)).toHaveCount(0);
    const duplicate = await page.request.post("/api/v1/transactions/submit", { data: { bodyHash: refund.bodyHash, witnessSets: witnesses } });
    expect(duplicate.status()).toBe(202);
    expect(await duplicate.json()).toMatchObject({ hash: refund.bodyHash, duplicate: true });
    const settled = await openConfirmed(page, refund, "Settled");
    await assertPayout(page, refund, settled, "100000000", escrow);
    await compareViews(page, providerPage, fund.depositId, "settled", null);
    const refundFee = await chainFee(page, refund, "renter");
    const afterRefund = await pairBalances(page, providerPage, fund.terms, "after-refund");
    expect(afterRefund.renter).toEqual({ asset: before.renter.asset, ada: afterReturn.renter.ada + 4_000_000n - refundFee });
    expect(afterRefund.provider).toEqual(afterReturn.provider);
    await button(providerPage, "Overview").click();
    await expect(providerPage.locator(".stats").getByText("0 Test USD", { exact: true })).toBeVisible();
    await button(page, "Overview").click();
    await expect(page.locator(".stats").getByText("0 Test USD", { exact: true })).toBeVisible();
    await button(page, "View DEMO-REFUND").click();
    await expect(page.getByText("Refunded amount", { exact: true })).toBeVisible();
    await expect(page.getByText("Returned ADA reserve · 4 ADA", { exact: true })).toBeVisible();
    await expect(page.getByText("Protected amount", { exact: true })).toHaveCount(0);
    await expect(page.locator(".history-list time")).toHaveCount(3);
    await expect(button(page, "Refund deposit")).toHaveCount(0);
    const replay = await page.request.post(`${addressPath(fund.depositId)}/refund/prepare`, { data: { payer: fund.terms.renter, currentRef: refund.currentRef } });
    expect(replay.status()).toBe(409);
    await screenshot(page, info, "06-refund-confirmed");
    await page.getByText("Transaction details", { exact: true }).click();
    await button(page, "Copy original funding reference").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(fund.depositId);
    await page.reload();
    await page.getByRole("button", { name: "View DEMO-REFUND" }).click();
    await expect(page.locator(".detail .state")).toHaveText("Settled");
    await expect(page.getByText("Refund settled", { exact: true })).toBeVisible();
    await safeStorage(page);
    await button(providerPage, "Overview").click();
    await button(providerPage, "Track a deposit").click();
    await modal(providerPage).getByLabel("Funding reference").fill(fund.depositId);
    await modalButton(providerPage, "Find deposit").click();
    await expect(providerPage.locator(".detail .state")).toHaveText("Settled");
    await safeStorage(providerPage);
    expect(otherFailures).toEqual([]);
    expect(failures).toEqual([]);
  } finally { await context.close(); }
});

test("mobile protects a disputed deposit until both independent sessions authorize the exact resolution", async ({ page, browser }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const failures = collectRuntime(page);
  const context = await browser.newContext({ baseURL: site, viewport: { width: 390, height: 844 } });
  const provider = await context.newPage();
  const providerFailures = collectRuntime(provider);
  try {
    await Promise.all([start(page), start(provider)]);
    await button(provider, "Rental provider").click();
    for (const control of [button(page, "Renter"), button(page, "Rental provider"), button(page, "Overview")]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await button(page, "New deposit").click();
    const fund = await prepareFunding(page, "DEMO-DISPUTE", "7.5");
    await submit(page, fund, [await sign(page, fund, "renter")]);
    await openConfirmed(page, fund, "Funded");
    const escrow = await scriptAddress(page, fund);
    await (await discover(provider, fund)).click();
    await compareViews(page, provider, fund.depositId, "funded", fund.depositId);
    const dispute = await prepare(provider, "Open dispute");
    await submit(provider, dispute, [await sign(provider, dispute, "provider")]);
    await openConfirmed(provider, dispute, "Disputed");
    const locked = await compareViews(page, provider, fund.depositId, "disputed", dispute.expectedOutputRef);
    for (const tab of [page, provider]) {
      await expect(tab.getByText(/Resolution requires mutual agreement. Funds may remain locked/)).toBeVisible();
      await expect(tab.getByRole("region", { name: "Deposit lifecycle" }).getByText("Dispute opened", { exact: true })).toBeVisible();
    }
    await assertEscrowOutput(page, locked.currentRef!, "7500000", escrow, fund.terms.asset.policyId + fund.terms.asset.assetName);
    await layout(page);
    await screenshot(provider, info, "dev0051-provider-disputed");
    await screenshot(page, info, "07-disputed-deposit");
    await button(provider, "Overview").click();
    await expect(button(provider, "View deposits")).toBeEnabled();
    await expect(provider.locator(".stats").getByText("7.5 Test USD", { exact: true })).toBeVisible();
    await screenshot(provider, info, "09-mobile-dashboard");
    await checkA11y(provider);
    const resolution = await prepare(page, "Resolve dispute");
    const renterWitness = await sign(page, resolution, "renter");
    await rejectSingleWitness(page, resolution, renterWitness);
    expect((await (await page.request.get(addressPath(fund.depositId))).json()).state).toBe("disputed");
    await recoverIn(provider, page, resolution);
    const providerWitness = await sign(provider, resolution, "provider");
    await expect(modal(page).getByText("2/2 signatures collected")).toBeVisible(readyTimeout);
    await expect(modal(provider).getByText("2/2 signatures collected")).toBeVisible();
    await submit(provider, resolution, [renterWitness, providerWitness]);
    await openConfirmed(provider, resolution, "Settled");
    await expect(modal(page).getByText("Confirmed on chain", { exact: true })).toBeVisible(readyTimeout);
    const settled = await openConfirmed(page, resolution, "Settled");
    await compareViews(page, provider, fund.depositId, "settled", null);
    await assertPayout(page, resolution, settled, "7500000", escrow);
    await expect(page.locator(".history-list").getByText("Dispute resolved", { exact: true })).toBeVisible();
    await layout(page);
    await screenshot(page, info, "08-dispute-resolved");
    await screenshot(provider, info, "dev0051-provider-resolved");
    await page.setViewportSize({ width: 360, height: 844 });
    await page.getByText("Transaction details", { exact: true }).click();
    await expect(button(page, "Copy original funding reference")).toBeVisible();
    await expect(button(page, "Copy settlement output reference")).toBeVisible();
    await layout(page);
    await safeStorage(page);
    await safeStorage(provider);
    expect(failures).toEqual([]);
    expect(providerFailures).toEqual([]);
  } finally { await context.close(); }
});

test("shared preparation survives reload and expires in browser time", async ({ page }) => {
  const failures = collectRuntime(page);
  await page.clock.install();
  await start(page);
  await button(page, "New deposit").click();
  const draft = await prepareFunding(page, "EXPIRY-CHECK", "1");
  await modalButton(page, "Share preparation").click();
  const link = await modal(page).getByLabel("Shared value").inputValue();
  expect(new URL(link).searchParams.get("prepare")).toBe(draft.bodyHash);
  await page.goto(link);
  await expect(modal(page).getByRole("heading", { name: "Fund deposit" })).toBeVisible(readyTimeout);
  await page.reload();
  await expect(modal(page).getByRole("heading", { name: "Fund deposit" })).toBeVisible(readyTimeout);
  await page.clock.fastForward(310_000);
  await expect(modal(page).getByRole("timer")).toHaveText("Expired");
  await expect(modalButton(page, "Sign transaction")).toBeDisabled();
  await expect(modalButton(page, "Submit transaction")).toBeDisabled();
  expect(failures).toEqual([]);
});

test("browser explains a failed API connection and recovers on retry", async ({ page }) => {
  await page.route("**/api/ready", (route) => route.abort("internetdisconnected"), { times: 1 });
  await page.goto("/");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Couldn't reach the service");
  await expect(button(page, "New deposit")).toBeDisabled();
  await button(page, "Retry connection").click();
  await expect(button(page, "Demo renter")).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(button(page, "New deposit")).toBeEnabled();
});

test("expired funding preparation can be replaced without copying an earlier approval", async ({ page }, info) => {
  await page.clock.install({ time: new Date(Date.now() + 360_000) });
  await start(page);
  await button(page, "New deposit").click();
  const expired = await prepareFunding(page, "REPLACE-PREPARATION", "2.25");
  await sign(page, expired, "renter");
  await expect(modal(page).getByText("1/1 signatures collected")).toBeVisible();
  await page.clock.fastForward(310_000);
  await expect(modal(page).getByRole("timer")).toHaveText("Expired");
  await expect(modalButton(page, "Signed")).toBeDisabled();
  await expect(modalButton(page, "Submit transaction")).toBeDisabled();
  await modalButton(page, "Prepare again").scrollIntoViewIfNeeded();
  await screenshot(page, info, "11-expired-preparation");
  await expect.poll(async () => (await (await page.request.get("/api/ready")).json()).slot).toBeGreaterThan(expired.validity.invalidHereafter - 300);
  const response = page.waitForResponse((item) => item.url() === `${site}/local-demo/fund` && item.request().method() === "POST");
  await modalButton(page, "Prepare again").click();
  const fresh = await (await response).json() as Preparation;
  expect(fresh.bodyHash).not.toBe(expired.bodyHash);
  expect(fresh.terms).toEqual(expired.terms);
  await expect(modal(page).getByText("0/1 signatures collected")).toBeVisible();
  await expect(modalButton(page, "Sign transaction")).toBeEnabled();
  await expect(modalButton(page, "Submit transaction")).toBeDisabled();
  console.info(`DEV005.2 REPLACEMENT ${expired.bodyHash} -> ${fresh.bodyHash} 0/1 sign enabled`);
  await safeStorage(page);
});

test("360 px wallet, sharing, lookup and guide remain usable and use provider holdings", async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page);
  const participants = await (await page.request.get("/local-demo/participants")).json();
  const { asset } = await (await page.request.get("/api/ready")).json();
  for (const role of ["renter", "provider"] as const) {
    if (role === "provider") await button(page, "Rental provider").click();
    const address = participants[role].address as string;
    const response = await page.request.get(`${indexer}addresses/${address}/utxos?count=100`);
    expect(response.ok()).toBe(true);
    const holdings = (await response.json() as { amount: { unit: string; quantity: string }[] }[]).flatMap(({ amount }) => amount);
    const sum = (unit: string) => holdings.filter((item) => item.unit === unit).reduce((total, item) => total + BigInt(item.quantity), 0n).toString();
    const indexed = page.waitForResponse((item) => item.url() === `${site}/api/v1/wallets/${address}/balance`);
    await button(page, `Demo ${role}`).click();
    const appResponse = await indexed;
    const summary = await appResponse.json();
    expect(appResponse.status(), String(summary.error?.code ?? "")).toBe(200);
    expect(summary).toMatchObject({ network: "local", address, asset, quantity: sum(asset.policyId + asset.assetName), lovelace: sum("lovelace") });
    await expect(modal(page).getByText(`${formatAmount(sum(asset.policyId + asset.assetName), 6)} Test USD`)).toBeVisible();
    await expect(modal(page).getByText(`${formatAmount(sum("lovelace"), 6)} ADA`, { exact: true }).first()).toBeVisible();
    await modalButton(page, "Copy wallet address").click();
    await expect(modal(page).getByRole("status")).toHaveText("Copied to clipboard.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);
    await layout(page);
    await checkA11y(page);
    if (role === "renter") await screenshot(page, info, "12-wallet-mobile");
    await modalButton(page, "Close dialog").click();
  }
  await button(page, "Track a deposit").click();
  const field = modal(page).getByLabel("Funding reference");
  await field.fill("malformed");
  await modalButton(page, "Find deposit").click();
  await expect(modal(page).getByRole("alert")).toContainText("hash#index");
  await field.fill(`${"0".repeat(64)}#0`);
  await modalButton(page, "Find deposit").click();
  await expect(modal(page).getByRole("alert")).toContainText("not registered");
  await modal(page).getByLabel("Preparation link or sharing code").fill("invalid");
  await modalButton(page, "Open preparation").click();
  await expect(modal(page).getByRole("alert")).toContainText("valid preparation link");
  await modalButton(page, "Close dialog").click();
  await button(page, "How it works").click();
  await expect(modal(page).getByText("Receive the funds")).toBeVisible();
  await expect(modal(page).getByText(/Funds may remain locked/)).toBeVisible();
  await layout(page);
  await checkA11y(page);
  await screenshot(page, info, "13-how-it-works-mobile");
  await safeStorage(page);
});
