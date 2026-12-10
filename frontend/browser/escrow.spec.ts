import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { DepositView, Preparation } from "../../off-chain/src/api/contracts.js";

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
  expect(result.request().postDataJSON()).toEqual({ bodyHash: draft.bodyHash, role });
  expect(result.ok()).toBe(true);
  return (await result.json() as { witnessSet: string }).witnessSet;
}

async function submit(page: Page, draft: Preparation, witnessSets: string[]) {
  const submitted = page.waitForResponse((item) => item.url() === `${site}/api/v1/transactions/submit` && item.request().method() === "POST");
  await modalButton(page, "Submit transaction").click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toEqual({ bodyHash: draft.bodyHash, witnessSets });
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

test("desktop funds a deposit, confirms return and settles the exact mutual refund", async ({ page, browser }, info) => {
  const failures = collectRuntime(page);
  await start(page);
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
  await button(page, "New deposit").click();
  await modal(page).getByLabel("Rental reference", { exact: false }).fill("DEMO-REFUND");
  await modal(page).getByLabel("Deposit amount", { exact: false }).fill("12.50");
  await screenshot(page, info, "02-create-deposit");
  await modal(page).getByLabel("Deposit amount", { exact: false }).fill("0");
  await modalButton(page, "Review deposit").click();
  await expect(modal(page).getByRole("alert")).toContainText("Enter an amount within");
  await modal(page).getByLabel("Deposit amount", { exact: false }).fill("12.50");
  await checkA11y(page);
  const fund = await prepare(page, "Review deposit", "Fund deposit");
  await submit(page, fund, [await sign(page, fund, "renter")]);
  const funded = await openConfirmed(page, fund, "Funded");
  expect(funded.terms?.quantity).toBe("12500000");
  await expect(button(page, "Confirm return")).toHaveCount(0);
  const wrongRole = await page.request.post(`${addressPath(fund.depositId)}/return/prepare`, { data: { payer: fund.terms.renter, currentRef: funded.currentRef } });
  expect(wrongRole.status()).toBe(400);
  await screenshot(page, info, "03-funded-deposit");
  const escrow = await scriptAddress(page, fund);
  await assertEscrowOutput(page, funded.currentRef!, "12500000", escrow, fund.terms.asset.policyId + fund.terms.asset.assetName);

  await button(page, "Rental provider").click();
  const returned = await prepare(page, "Confirm return");
  await submit(page, returned, [await sign(page, returned, "provider")]);
  const returnedState = await openConfirmed(page, returned, "Returned");
  await screenshot(page, info, "04-vehicle-returned");
  const stale = await page.request.post(`${addressPath(fund.depositId)}/refund/prepare`, { data: { payer: fund.terms.renter, currentRef: funded.currentRef } });
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: "STALE_PLAN" } });

  await button(page, "Renter").click();
  const refund = await prepare(page, "Refund deposit");
  expect(refund.currentRef).toBe(returnedState.currentRef);
  const renterWitness = await sign(page, refund, "renter");
  await expect(modal(page).getByText("Witness collected")).toHaveCount(1);
  await rejectSingleWitness(page, refund, renterWitness);
  await screenshot(page, info, "05-mutual-signature-pending");
  await checkA11y(page);
  await modalButton(page, "Rental provider").click();
  const witnesses = [renterWitness, await sign(page, refund, "provider")];
  await submit(page, refund, witnesses);
  const duplicate = await page.request.post("/api/v1/transactions/submit", { data: { bodyHash: refund.bodyHash, witnessSets: witnesses } });
  expect(duplicate.status()).toBe(202);
  expect(await duplicate.json()).toMatchObject({ hash: refund.bodyHash, duplicate: true });
  const settled = await openConfirmed(page, refund, "Settled");
  await assertPayout(page, refund, settled, "12500000", escrow);
  await expect(button(page, "Refund deposit")).toHaveCount(0);
  const replay = await page.request.post(`${addressPath(fund.depositId)}/refund/prepare`, { data: { payer: fund.terms.renter, currentRef: refund.currentRef } });
  expect(replay.status()).toBe(409);
  await screenshot(page, info, "06-refund-confirmed");
  await page.reload();
  await page.getByRole("button", { name: "View DEMO-REFUND" }).click();
  await expect(page.locator(".detail .state")).toHaveText("Settled");
  await expect(page.getByText("Refund settled", { exact: true })).toBeVisible();
  await safeStorage(page);
  expect(failures).toEqual([]);
});

test("mobile protects a disputed deposit until both roles authorize the exact resolution", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const failures = collectRuntime(page);
  await start(page);
  for (const control of [button(page, "Renter"), button(page, "Rental provider"), button(page, "Overview")]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await button(page, "New deposit").click();
  const fund = await prepareFunding(page, "DEMO-DISPUTE", "7.5");
  await submit(page, fund, [await sign(page, fund, "renter")]);
  await openConfirmed(page, fund, "Funded");
  const escrow = await scriptAddress(page, fund);
  await button(page, "Rental provider").click();
  const dispute = await prepare(page, "Open dispute");
  await submit(page, dispute, [await sign(page, dispute, "provider")]);
  const locked = await openConfirmed(page, dispute, "Disputed");
  await expect(page.getByText(/Resolution requires mutual agreement. Funds may remain locked/)).toBeVisible();
  await assertEscrowOutput(page, locked.currentRef!, "7500000", escrow, fund.terms.asset.policyId + fund.terms.asset.assetName);
  await layout(page);
  await screenshot(page, info, "07-disputed-deposit");
  await button(page, "Overview").click();
  await expect(button(page, "View deposits")).toBeEnabled();
  await expect(page.locator(".stats").getByText("7.5 Test USD", { exact: true })).toBeVisible();
  await screenshot(page, info, "09-mobile-dashboard");
  await checkA11y(page);
  await page.getByRole("button", { name: "View DEMO-DISPUTE" }).click();
  await button(page, "Renter").click();
  const resolution = await prepare(page, "Resolve dispute");
  const renterWitness = await sign(page, resolution, "renter");
  await rejectSingleWitness(page, resolution, renterWitness);
  expect((await (await page.request.get(addressPath(fund.depositId))).json()).state).toBe("disputed");
  await modalButton(page, "Rental provider").click();
  await submit(page, resolution, [renterWitness, await sign(page, resolution, "provider")]);
  const settled = await openConfirmed(page, resolution, "Settled");
  await assertPayout(page, resolution, settled, "7500000", escrow);
  await expect(page.getByText("Dispute resolved", { exact: true })).toBeVisible();
  await layout(page);
  await screenshot(page, info, "08-dispute-resolved");
  await safeStorage(page);
  expect(failures).toEqual([]);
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
