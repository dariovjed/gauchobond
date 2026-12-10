// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";
import { createClient } from "./api";
import { createDemo } from "./demo";

const web = process.env.DEV003_WEB_URL;
const signer = process.env.DEV003_SIGNER_URL;
const chain = process.env.INDEXER_URL;
const client = createClient(`${web}/api`);
const demo = createDemo(web);
const wait = { timeout: 45_000 };
const button = (name: string) => screen.getByRole("button", { name });
const dialog = () => within(screen.getByRole("dialog"));

afterEach(() => { cleanup(); localStorage.clear(); });

function click(name: string) { fireEvent.click(button(name)); }
function dialogClick(name: string) { fireEvent.click(dialog().getByRole("button", { name })); }
function field(label: string, value: string) { fireEvent.change(dialog().getByLabelText(new RegExp(`^${label}`)), { target: { value } }); }

async function signAndConfirm(label: string, mutual = false) {
  const review = await screen.findByRole("dialog", {}, wait);
  const local = within(review);
  await waitFor(() => expect((local.getByRole("button", { name: "Sign transaction" }) as HTMLButtonElement).disabled).toBe(false), wait);
  dialogClick("Sign transaction");
  await local.findByText("Witness collected", {}, wait);
  if (mutual) {
    expect((local.getByRole("button", { name: "Submit transaction" }) as HTMLButtonElement).disabled).toBe(true);
    dialogClick("Rental provider");
    dialogClick("Sign transaction");
    await waitFor(() => expect(local.getAllByText("Witness collected")).toHaveLength(2), wait);
  }
  const txHash = local.getByText("Body hash", { selector: "dt" }).nextElementSibling?.textContent;
  dialogClick("Submit transaction");
  await local.findByText("Confirmed on chain", {}, wait);
  dialogClick("View confirmed deposit");
  console.info(`DEV003 ${label} ${txHash}`);
  return txHash!;
}

async function newDeposit(label: string, amount: string) {
  render(<App client={client} demo={demo} />);
  await screen.findByRole("button", { name: "Demo renter" }, wait);
  click("New deposit");
  field("Rental reference", label);
  field("Deposit amount", amount);
  dialogClick("Review deposit");
  await screen.findByRole("heading", { name: "Fund deposit" }, wait);
  await signAndConfirm(`${label}_FUNDED`);
  await screen.findByText("Funded", {}, wait);
  return screen.getByText("Deposit ID", { selector: "dt" }).nextElementSibling!.textContent!;
}

async function payout(id: string, hash: string, amount: string) {
  const state = await client.deposit(id);
  expect(state).toMatchObject({ state: "settled", currentRef: null, terms: { quantity: amount, reserveLovelace: "4000000" } });
  const ref = state.settlementRef!;
  expect(ref.split("#")[0]).toBe(hash);
  const response = await fetch(`${chain}txs/${hash}`);
  expect(response.ok).toBe(true);
  const entry = await response.json();
  const output = entry.outputs.find((item: { output_index: number }) => item.output_index === Number(ref.split("#")[1]));
  expect(output.address).toBe(state.terms?.renter);
  expect(output.amount).toHaveLength(2);
  expect(output.amount).toEqual(expect.arrayContaining([
    expect.objectContaining({ unit: "lovelace", quantity: "4000000" }),
    expect.objectContaining({ unit: state.terms!.asset.policyId + state.terms!.asset.assetName, quantity: amount }),
  ]));
  const current = state.history[state.history.length - 2].outputRef;
  expect(entry.inputs.some((input: { tx_hash: string; output_index: number }) => `${input.tx_hash}#${input.output_index}` === current)).toBe(true);
  console.info(`DEV003 PAYOUT ${ref} ${amount} mock units 4000000 lovelace`);
}

(web && signer && chain ? describe : describe.skip)("UI components against real HTTP and the local Yaci ledger", () => {
  it("funds, confirms vehicle return, collects both signatures and displays the exact settled refund", async () => {
    const id = await newDeposit("REFUND", "12.5");
    expect(screen.queryByRole("button", { name: "Confirm return" })).toBeNull();
    click("Rental provider");
    click("Confirm return");
    await screen.findByRole("heading", { name: "Confirm return" }, wait);
    await signAndConfirm("RETURN_CONFIRMED");
    await screen.findByText("Returned", {}, wait);
    click("Renter");
    click("Refund deposit");
    await screen.findByRole("heading", { name: "Refund deposit" }, wait);
    const hash = await signAndConfirm("MUTUAL_REFUND", true);
    await screen.findByText("Settled", {}, wait);
    await payout(id, hash, "12500000");
  }, 150_000);

  it("opens a dispute and keeps it protected until both participants resolve it", async () => {
    const id = await newDeposit("DISPUTE", "7.5");
    click("Open dispute");
    await screen.findByRole("heading", { name: "Open dispute" }, wait);
    await signAndConfirm("DISPUTE_OPENED");
    await screen.findByText("Disputed", {}, wait);
    expect(screen.getByText(/Funds may remain locked/)).toBeTruthy();
    click("Resolve dispute");
    await screen.findByRole("heading", { name: "Resolve dispute" }, wait);
    const hash = await signAndConfirm("DISPUTE_RESOLVED", true);
    await screen.findByText("Settled", {}, wait);
    await payout(id, hash, "7500000");
  }, 150_000);

  it("rejects direct signer access and never signs caller-supplied or unrecognized transactions", async () => {
    expect((await fetch(`${signer}/local-demo/participants`)).status).toBe(403);
    const post = (payload: object) => fetch(`${web}/local-demo/sign`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const bodyHash = "0".repeat(64);
    expect((await post({ role: "renter", bodyHash })).status).toBe(404);
    expect((await post({ role: "renter", bodyHash, unsignedCbor: "a0" })).status).toBe(400);
    expect((await fetch(`${web}/local-demo/participants`, { headers: { Origin: "http://127.0.0.1:5900" } })).status).toBe(403);
  });
});
