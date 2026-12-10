import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, ArrowDownLeft, ArrowLeft, ArrowRight, Check, ChevronRight, CircleHelp, Clipboard, Clock3, Coins, LayoutDashboard, Link2, Plus, RefreshCw, Shield, ShieldCheck, Wallet, X } from "lucide-react";
import { RequestError, type Client, type Confirmation, type DemoAdapter, type DepositView, type Identity, type Preparation, type Readiness, type Role, type Transition } from "./api";
import { activities, assetDisplay, confirmationText, eligibleActions, formatAmount, hashPattern, networkLabels, operations, parseAmount, refPattern, roles, secondsRemaining, short, states, validateWitness, type Witness } from "./model";
import { connectWallet, discoverWallets, paymentKeyHash, type Signer } from "./wallet";

type Screen = "overview" | "deposits" | "activity";
type SavedDeposit = { id: string; label: string };
type Result = { view?: DepositView; issue?: string };
const explain = "Resolution requires mutual agreement. Funds may remain locked if the parties cannot agree.";
const readError = (error: unknown) => error instanceof Error ? error.message : "Something went wrong. Please try again.";

function savedDeposits(key: string): SavedDeposit[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]") as SavedDeposit[];
    return value.filter((item) => refPattern.test(item.id) && typeof item.label === "string").slice(0, 100);
  } catch { return []; }
}

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const node = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = node.current;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
  }, []);
  return <dialog ref={node} aria-labelledby="dialog-title" onCancel={(event) => { event.preventDefault(); close(); }}>
    <div className="dialog-head"><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}><X size={20} /></button></div>
    {children}
  </dialog>;
}

function Status({ state }: { state: DepositView["state"] }) {
  return <span className={`state ${state}`}><span />{states[state]}</span>;
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return <div className="empty"><span className="empty-icon"><Shield size={26} /></span><h3>{title}</h3>{children}</div>;
}

export function App({ client, demo }: { client: Client; demo?: DemoAdapter }) {
  const [screen, setScreen] = useState<Screen>("overview");
  const [ready, setReady] = useState<Readiness>();
  const [serviceIssue, setServiceIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [identities, setIdentities] = useState<Record<Role, Identity>>();
  const [role, setRole] = useState<Role>("renter");
  const [wallet, setWallet] = useState<Signer>();
  const [walletOptions, setWalletOptions] = useState<ReturnType<typeof discoverWallets>>([]);
  const [dialog, setDialog] = useState<"wallet" | "create" | "track" | "review" | "help">();
  const [saved, setSaved] = useState<SavedDeposit[]>([]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [selection, setSelection] = useState<string>();
  const [draft, setDraft] = useState<Preparation>();
  const [draftLabel, setDraftLabel] = useState("");
  const [witnesses, setWitnesses] = useState<Record<string, Witness>>({});
  const [imported, setImported] = useState("");
  const [tx, setTx] = useState<Confirmation>();
  const [submitted, setSubmitted] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [shared, setShared] = useState("");
  const [form, setForm] = useState({ label: "", provider: "", amount: "" });
  const [reference, setReference] = useState("");
  const [shareHash, setShareHash] = useState("");
  const resumeReview = useRef(false);
  const refreshVersion = useRef(0);
  const network = ready?.network;
  const localDemo = demo && network === "local" ? demo : undefined;
  const identity = localDemo ? identities?.[role] : wallet;
  const display = assetDisplay(ready);
  const configuredNetwork = import.meta.env.VITE_GAUCHOBOND_NETWORK;
  const matchingNetwork = !configuredNetwork || network === configuredNetwork;
  const networkOkay = Boolean(ready && matchingNetwork && (!demo || network === "local")) && !serviceIssue;
  const storageKey = ready ? `gauchobond:${ready.network}:${ready.asset.policyId}${ready.asset.assetName}` : "";

  const loadReadiness = useCallback(async () => {
    try { setReady(await client.ready()); setServiceIssue(""); }
    catch (error) { setServiceIssue(readError(error)); }
  }, [client]);
  useEffect(() => {
    void loadReadiness();
    const timer = setInterval(() => void loadReadiness(), 12_000);
    return () => clearInterval(timer);
  }, [loadReadiness]);
  useEffect(() => {
    if (!localDemo) return;
    let active = true;
    void localDemo.participants().then((data) => { if (active) setIdentities(data); }).catch((error) => { if (active) setIssue(readError(error)); });
    return () => { active = false; };
  }, [localDemo]);
  useEffect(() => { setSaved(storageKey ? savedDeposits(storageKey) : []); setResults({}); setSelection(undefined); }, [storageKey]);

  const refresh = useCallback(async (items: SavedDeposit[]) => {
    const version = ++refreshVersion.current;
    setLoading(true);
    const entries = await Promise.all(items.map(async ({ id }) => {
      try { return [id, { view: await client.deposit(id) }] as const; }
      catch (error) { return [id, { issue: readError(error) }] as const; }
    }));
    if (version === refreshVersion.current) {
      setResults(Object.fromEntries(entries));
      setLoading(false);
    }
  }, [client]);
  useEffect(() => { if (storageKey) void refresh(saved); }, [refresh, saved, storageKey]);

  function addDeposit(id: string, label = "") {
    if (!storageKey) return;
    setSaved((existing) => {
      const previous = existing.find((entry) => entry.id === id);
      if (previous && !label) return existing;
      const next = [{ id, label: label || previous?.label || "" }, ...existing.filter((entry) => entry.id !== id)].slice(0, 100);
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Continue with the current tab's list. */ }
      return next;
    });
  }

  function showDraft(prepared: Preparation, label = "") {
    setDraft(prepared); setDraftLabel(label); setWitnesses({}); setImported(""); setTx(undefined);
    setSubmitted(false); setNow(Date.now()); setShared(""); setDialog("review");
  }

  async function task(work: () => Promise<void>) {
    setBusy(true); setIssue(""); setNotice("");
    try { await work(); }
    catch (error) { setIssue(readError(error)); }
    finally { setBusy(false); }
  }

  const sharedHash = useRef(new URLSearchParams(window.location.search).get("prepare"));
  useEffect(() => {
    if (!networkOkay || !sharedHash.current) return;
    const hash = sharedHash.current;
    sharedHash.current = null;
    void task(async () => {
      if (!hashPattern.test(hash)) throw new Error("The shared preparation reference is invalid.");
      showDraft(await client.preparation(hash));
    });
  }, [client, networkOkay]);

  useEffect(() => {
    if (!draft || dialog !== "review") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [draft, dialog]);
  const checking = draft && submitted && tx?.status !== "confirmed" && tx?.status !== "invalid";
  useEffect(() => {
    if (!draft || !checking || dialog !== "review") return;
    let active = true;
    const update = async () => {
      try {
        const result = await client.confirmation(draft.bodyHash);
        if (active) setTx(result);
      } catch (error) { if (active) setIssue(readError(error)); }
    };
    const timer = setInterval(() => void update(), 1500);
    return () => { active = false; clearInterval(timer); };
  }, [checking, client, dialog, draft]);

  const select = (id: string) => { setSelection(id); setIssue(""); setNotice(""); };
  const navigate = (tab: Screen) => { setScreen(tab); setSelection(undefined); setIssue(""); setNotice(""); };
  const open = (type: typeof dialog) => { setDialog(type); setIssue(""); setNotice(""); };
  const close = () => { if (!busy) open(dialog === "wallet" && resumeReview.current ? "review" : undefined); };
  const openWallet = (resume = false) => { resumeReview.current = resume; setWalletOptions(discoverWallets()); open("wallet"); };
  const create = () => { if (!identity) openWallet(); else open("create"); };

  const loadPlan = (event: FormEvent) => {
    event.preventDefault();
    void task(async () => {
      if (!hashPattern.test(shareHash.trim())) throw new Error("Enter a transaction body hash.");
      showDraft(await client.preparation(shareHash.trim()));
    });
  };

  const prepareFunding = (event: FormEvent) => {
    event.preventDefault();
    void task(async () => {
      if (!networkOkay || !identity || (localDemo && role !== "renter")) throw new Error("Connect the renter to prepare funding.");
      const quantity = parseAmount(form.amount.trim(), display.decimals);
      const prepared = localDemo ? await localDemo.fund(quantity) : await client.fund({ renter: identity.address, provider: form.provider.trim(), quantity });
      showDraft(prepared, form.label.trim());
    });
  };

  const prepareTransition = (deposit: DepositView, operation: Transition) => void task(async () => {
    if (!networkOkay || !identity || !deposit.currentRef || !eligibleActions(deposit, identity).includes(operation)) throw new Error("Refresh the deposit before preparing this action.");
    const prepared = localDemo
      ? await localDemo.prepare(role, deposit.id, operation, deposit.currentRef)
      : await client.prepare(deposit.id, operation, { payer: identity.address, currentRef: deposit.currentRef });
    showDraft(prepared);
  });

  const sign = () => void task(async () => {
    if (!draft || !identity || !networkOkay || draft.network !== network || !secondsRemaining(draft, Date.now(), ready)) throw new Error("This preparation is unavailable. Prepare a fresh transaction.");
    const latest = await client.preparation(draft.bodyHash);
    if (latest.unsignedCbor !== draft.unsignedCbor || latest.expiresAt !== draft.expiresAt) throw new Error("The preparation changed. Open a fresh review and collect new witnesses.");
    const witnessSet = localDemo ? await localDemo.sign(role, draft.bodyHash) : await wallet?.sign(draft);
    const witness = validateWitness(draft, { bodyHash: draft.bodyHash, keyHash: identity.keyHash, witnessSet });
    setWitnesses((existing) => ({ ...existing, [witness.keyHash]: witness }));
  });

  const submit = () => void task(async () => {
    if (!draft || !networkOkay || draft.network !== network || !secondsRemaining(draft, Date.now(), ready)) throw new Error("This preparation expired or belongs to a different network.");
    const body = { bodyHash: draft.bodyHash, witnessSets: draft.requiredSigners.map(({ keyHash }) => witnesses[keyHash].witnessSet) };
    try {
      const result = await client.submit(body);
      setSubmitted(true);
      addDeposit(draft.depositId, draftLabel);
      setNotice(result.duplicate ? "This transaction was previously submitted." : "Transaction submitted.");
    } catch (error) {
      if (error instanceof RequestError && ["CONNECTION_ERROR", "REQUEST_TIMED_OUT", "PROVIDER_UNAVAILABLE"].includes(error.code)) setSubmitted(true);
      throw error;
    }
  });

  const openConfirmed = () => {
    if (!draft) return;
    addDeposit(draft.depositId, draftLabel); select(draft.depositId); void refresh(saved.some(({ id }) => id === draft.depositId) ? saved : [...saved, { id: draft.depositId, label: draftLabel }]);
    setDialog(undefined); setNotice("Transaction confirmed on chain.");
  };

  async function copy(value: string) {
    setShared(value);
    try { await navigator.clipboard.writeText(value); setNotice("Copied to clipboard."); }
    catch { setNotice("Copy the value shown below."); }
  }

  const values = saved.flatMap(({ id, label }) => results[id]?.view ? [{ view: results[id].view!, label }] : []);
  const active = values.filter(({ view }) => view.currentRef && view.terms);
  const total = active.reduce((sum, { view }) => sum + BigInt(view.terms!.quantity), 0n);
  const actionCount = active.filter(({ view }) => eligibleActions(view, identity).length > 0).length;
  const summaryReady = networkOkay && !loading && saved.every(({ id }) => results[id]?.view);
  const recent = values.flatMap(({ view, label }) => view.history.slice().reverse().map((step) => ({ ...step, id: view.id, label })));
  const detail = selection ? results[selection]?.view : undefined;
  const selectedLabel = saved.find(({ id }) => id === selection)?.label;
  const remaining = draft ? secondsRemaining(draft, now, ready) : 0;
  const canSign = draft && identity && draft.network === network && draft.requiredSigners.some(({ keyHash }) => keyHash === identity.keyHash);
  const ownWitness = identity ? witnesses[identity.keyHash] : undefined;
  const canSubmit = draft && draft.requiredSigners.every(({ keyHash }) => witnesses[keyHash]);
  const networkLabel = network ? networkLabels[network] : "Network unavailable";
  const providerDemo = Boolean(localDemo && role === "provider");
  const currentScreen = selection ? "deposits" : screen;

  const activityList = (limit = Infinity) => recent.length ? <ul className="activity-list">
    {recent.slice(0, limit).map((step) => <li key={step.transactionHash}><div className="activity-icon"><Check size={14} /></div><div><button className="text-button" onClick={() => select(step.id)}>{activities[step.operation]}</button><small>{step.label || short(step.transactionHash)}</small></div></li>)}
  </ul> : <div className="activity-empty"><Clock3 size={20} /><p>Confirmed transactions will appear here.</p></div>;

  const depositList = <section className="panel deposit-panel" aria-labelledby="deposits-title">
    <div className="panel-heading"><div><h2 id="deposits-title">Your deposits</h2><p>Track the status of your rental guarantees.</p></div><button className="button secondary compact" onClick={() => open("track")}><Link2 size={16} /> Track deposit</button></div>
    {loading && <p className="list-status" role="status">Loading deposits…</p>}
    {saved.length ? <div className="table-scroll"><table><thead><tr><th>Rental reference</th><th>Protected amount</th><th>Status</th><th><span className="sr-only">View</span></th></tr></thead>
      <tbody>{saved.map(({ id, label }) => { const result = results[id]; return <tr key={id}>
        <td><strong>{label || "Security deposit"}</strong><small>{short(id)}</small></td>
        <td>{result?.view?.terms ? `${formatAmount(result.view.terms.quantity, display.decimals)} ${display.symbol}` : "—"}</td>
        <td>{result?.view ? <Status state={result.view.state} /> : <small>{result?.issue ? "Unavailable" : "Loading…"}</small>}</td>
        <td><button className="icon-button" aria-label={`View ${label || ("deposit " + short(id))}`} onClick={() => select(id)}><ChevronRight size={17} /></button></td>
      </tr>; })}</tbody></table></div>
      : !loading && <Empty title="No deposits yet"><p>Create a deposit or track one using its funding reference.</p><button className="button primary compact" onClick={create} disabled={!networkOkay || Boolean(localDemo && role === "provider")}><Plus size={17} /> Create deposit</button></Empty>}
  </section>;

  const errors = issue && <p className="message error" role="alert">{issue}</p>;
  const feedback = notice && <p className="message success" role="status">{notice}</p>;
  return <div className="workspace">
    <aside className="sidebar">
      <button className="brand" onClick={() => navigate("overview")}><span className="brand-icon"><ShieldCheck size={25} strokeWidth={2.3} /></span><span>Gaucho<span className="brand-accent">Bond</span><small>Rental deposit workspace</small></span></button>
      <nav aria-label="Workspace"><button className={currentScreen === "overview" ? "nav-active" : ""} aria-current={currentScreen === "overview" ? "page" : undefined} onClick={() => navigate("overview")}><LayoutDashboard size={18} /> Overview</button>
      <button className={currentScreen === "deposits" ? "nav-active" : ""} aria-current={currentScreen === "deposits" ? "page" : undefined} onClick={() => navigate("deposits")}><Shield size={18} /> Deposits</button>
      <button className={currentScreen === "activity" ? "nav-active" : ""} aria-current={currentScreen === "activity" ? "page" : undefined} onClick={() => navigate("activity")}><Activity size={18} /> Activity</button></nav>
      <div className="sidebar-bottom"><button className="help-link" onClick={() => open("help")}><CircleHelp size={18} /> How it works <ArrowRight size={14} /></button>
        <div className="chain-note"><span className="chain-icon"><ShieldCheck size={18} /></span><div><strong>Cardano escrow</strong><small>{network ? networkLabel : "Checking network"}</small></div></div></div>
    </aside>

    <div className="main-area">
      <header className="topbar"><div className="breadcrumb"><span>Workspace</span><ChevronRight size={15} /><strong>{selection ? "Deposit details" : screen.charAt(0).toUpperCase() + screen.slice(1)}</strong></div>
        <div className="header-actions"><span className={`network ${networkOkay ? "online" : ""}`}><span />{networkLabel}</span>
          <button className="button secondary compact wallet-button" onClick={() => openWallet()}><Wallet size={17} />{identity?.name ?? "Connect wallet"}</button></div>
      </header>
      <main>
        {!ready && !serviceIssue && <p className="message" role="status">Connecting to the escrow API…</p>}
        {serviceIssue && <div className="message error" role="alert">{serviceIssue} <button className="text-button" onClick={() => void loadReadiness()}>Retry connection</button></div>}
        {ready && !matchingNetwork && <p className="message error" role="alert">The API network differs from the configured frontend network.</p>}
        {demo && ready && !localDemo && <p className="message error" role="alert">Demo signing requires the local devnet.</p>}
        {localDemo && <div className="demo-banner"><div><span className="demo-tag">LOCAL DEMO</span> <span>Test identities and mock funds</span></div><div className="role-switch" role="group" aria-label="Demo participant">{(["renter", "provider"] as const).map((item) => <button key={item} aria-pressed={role === item} onClick={() => setRole(item)}>{roles[item]}</button>)}</div></div>}
        {!dialog && <>{errors}{feedback}</>}
        {selection ? <>
          <button className="text-button back" onClick={() => navigate("deposits")}><ArrowLeft size={16} /> All deposits</button>
          <section className="panel detail"><div className="panel-heading"><div><h1>{selectedLabel || "Security deposit"}</h1><p>Deposit details</p></div><button className="button secondary compact" onClick={() => void refresh(saved)} disabled={loading}><RefreshCw size={16} /> Refresh</button></div>
            {detail ? <><div className="detail-amount"><div><small>Protected amount</small><strong>{detail.terms ? `${formatAmount(detail.terms.quantity, display.decimals)} ${display.symbol}` : "—"}</strong></div><Status state={detail.state} /></div>
              {detail.state === "disputed" && <p className="message warning">The deposit remains protected. {explain}</p>}
              {detail.state === "pending" && <p className="message">Funding is awaiting confirmation. Refresh to check the chain.</p>}
              {detail.state === "settled" && <p className="message success"><Check size={16} /> The full deposit and ADA reserve have been returned to the renter.</p>}
              <div className="action-row">{eligibleActions(detail, identity).map((operation) => <button key={operation} className={`button ${operation === "dispute" ? "secondary" : "primary"}`} disabled={busy || !networkOkay} onClick={() => prepareTransition(detail, operation)}>{operations[operation]}</button>)}</div>
              {!identity && detail.currentRef && <p className="muted">Connect the participant's wallet to see available actions.</p>}
              <details className="technical"><summary>Transaction details</summary><dl><dt>Deposit ID</dt><dd>{detail.id}</dd><dt>Funding transaction</dt><dd>{detail.id.split("#")[0]}</dd><dt>Current escrow UTxO</dt><dd>{detail.currentRef ?? "None"}</dd><dt>Settlement output</dt><dd>{detail.settlementRef ?? "Pending settlement"}</dd>{detail.terms && <><dt>Renter</dt><dd>{detail.terms.renter}</dd><dt>Rental provider</dt><dd>{detail.terms.provider}</dd><dt>ADA reserve</dt><dd>{formatAmount(detail.terms.reserveLovelace, 6)} ADA</dd><dt>Asset policy and name</dt><dd>{detail.terms.asset.policyId} / {detail.terms.asset.assetName || "Empty name"}</dd></>}</dl></details>
              <h2 className="history-title">Transaction history</h2><ul className="history-list">{detail.history.map((step) => <li key={step.transactionHash}><strong>{activities[step.operation]}</strong><code>{step.transactionHash}</code></li>)}</ul>
            </> : <p className="message" role="status">{results[selection]?.issue || "Checking the deposit on chain…"}</p>}
          </section></> : screen === "activity" ? <section className="panel main-activity"><div className="panel-heading"><div><h1>Activity</h1><p>Confirmed transactions for deposits you track.</p></div></div>{activityList()}</section> : <>
          {screen === "overview" ? <><section className="hero"><div className="hero-content"><span className="hero-label"><ShieldCheck size={17} /> Vehicle rental escrow</span><h1>Secure deposits.<br />No credit card.</h1><p>Create and manage refundable security deposits for vehicle rentals.</p><div className="hero-actions">{providerDemo ? <button className="button hero-primary" onClick={() => navigate("deposits")}><Shield size={19} /> View deposits</button> : <button className="button hero-primary" onClick={create} disabled={!networkOkay}><Plus size={19} /> New deposit</button>}<button className="button hero-secondary" onClick={() => open("track")}>Track a deposit <ArrowRight size={17} /></button></div></div></section>
          <section className="stats" aria-label="Deposit summary">{[
            { label: "Protected balance", icon: Coins, value: summaryReady ? `${formatAmount(total.toString(), display.decimals)} ${display.symbol}` : "—", hint: "In active escrow" },
            { label: "Active deposits", icon: ShieldCheck, value: summaryReady ? active.length : "—", hint: "Funded, returned or disputed" },
            { label: "Available actions", icon: ArrowDownLeft, value: summaryReady ? actionCount : "—", hint: "For this participant" },
          ].map(({ label, icon: Icon, value, hint }) => <div className="panel stat" key={label}><div><h2>{label}</h2><span className="stat-icon"><Icon size={18} /></span></div><strong>{value}</strong><small>{hint}</small></div>)}</section></> : <div className="section-title"><div><h1>Deposits</h1><p>Manage your vehicle rental guarantees.</p></div><button className="button primary" onClick={create} disabled={!networkOkay || Boolean(localDemo && role === "provider")}><Plus size={19} /> New deposit</button></div>}
          <div className={screen === "overview" ? "dashboard-grid" : ""}>{depositList}{screen === "overview" && <aside className="panel activity-panel"><div className="panel-heading"><div><h2>Recent activity</h2><p>Confirmed on chain</p></div><Activity size={19} /></div>{activityList(4)}<button className="text-button activity-more" onClick={() => navigate("activity")}>View activity <ArrowRight size={15} /></button></aside>}</div>
        </>}
        <footer><span>GauchoBond</span><span>Vehicle rental security deposits</span></footer>
      </main>
    </div>

    {dialog === "wallet" && <Modal title={localDemo ? "Demo participant" : "Connect wallet"} close={close}>{errors}
      {localDemo ? <><p className="muted">These disposable wallets operate on the local devnet.</p>{identity && <code className="address">{identity.address}</code>}</> : <>
      {wallet && <div className="message"><strong>{wallet.name}</strong><code className="address">{wallet.address}</code><button className="button secondary" onClick={() => { setWallet(undefined); close(); }}>Disconnect</button></div>}
      {walletOptions.length ? <div className="wallet-options">{walletOptions.map(([id, extension]) => <button key={id} className="button secondary" disabled={busy} onClick={() => void task(async () => { setWallet(await connectWallet(extension)); setDialog(resumeReview.current ? "review" : undefined); })}><Wallet size={18} /> {extension.name}</button>)}</div> : <p className="muted">No CIP-30 wallet is available in this browser. Open the workspace in a browser with a compatible wallet.</p>}
      <p className="muted">Select the workspace's test network in the wallet before signing.</p></>}</Modal>}

    {dialog === "create" && <Modal title="Create security deposit" close={close}><p className="muted">Review the amount and fees before signing with the renter's wallet.</p>{errors}{feedback}<form onSubmit={prepareFunding}>
      <label>Rental reference<input required maxLength={60} value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder="e.g. Rental 1042" /><small>Saved in this browser only.</small></label>
      <label>Renter address<input readOnly value={identity?.address ?? ""} /></label>
      <label>Rental provider address<input required maxLength={120} readOnly={Boolean(localDemo)} value={localDemo ? identities?.provider.address ?? "" : form.provider} onChange={(event) => setForm({ ...form, provider: event.target.value })} placeholder="addr_test1…" /></label>
      <label>Deposit amount <small>{display.symbol}</small><input required inputMode="decimal" maxLength={60} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="0.00" /></label>
      <div className="form-footer"><span>Plus a refundable 4 ADA reserve</span><button className="button primary" disabled={busy || !networkOkay}>{busy ? "Preparing…" : "Review deposit"} <ArrowRight size={17} /></button></div>
    </form></Modal>}

    {dialog === "track" && <Modal title="Track a deposit" close={close}>{errors}{feedback}<form onSubmit={(event) => { event.preventDefault(); void task(async () => {
      const id = reference.trim(); if (!refPattern.test(id)) throw new Error("Enter a funding reference in transaction hash#index form.");
      const view = await client.deposit(id); setResults((existing) => ({ ...existing, [id]: { view } })); addDeposit(id); select(id); setDialog(undefined);
    }); }}><label>Funding reference<input required maxLength={76} value={reference} onChange={(event) => setReference(event.target.value)} placeholder="Transaction hash#index" /></label><button className="button primary" disabled={busy || !networkOkay}>{busy ? "Checking…" : "Find deposit"}</button></form>
    <form className="alternate-form" onSubmit={loadPlan}><label>Shared preparation hash<input value={shareHash} onChange={(event) => setShareHash(event.target.value)} maxLength={64} required placeholder="Transaction body hash" /></label><button className="button secondary" disabled={busy || !networkOkay}>Open preparation</button></form></Modal>}

    {dialog === "help" && <Modal title="How escrow works" close={close}><ol className="help-steps"><li><strong>Fund the deposit.</strong> The renter locks the asset and an ADA reserve.</li><li><strong>Confirm the return.</strong> The rental provider confirms that the vehicle was returned.</li><li><strong>Authorize the refund.</strong> Both participants approve the same transaction to return the full protected amount and reserve.</li></ol><p className="message warning">Either participant can open a dispute. {explain}</p></Modal>}

    {dialog === "review" && draft && <Modal title={operations[draft.operation]} close={close}>{errors}{feedback}
      <div className="review-amount"><strong>{formatAmount(draft.terms.quantity, display.decimals)} {display.symbol}</strong><span>{networkLabels[draft.network]}</span></div>
      <dl className="review-grid"><dt>{draft.operation === "refund" || draft.operation === "resolve" ? "Refund recipient" : "Renter"}</dt><dd title={draft.terms.renter}>{short(draft.terms.renter)}</dd><dt>Refundable reserve</dt><dd>{formatAmount(draft.terms.reserveLovelace, 6)} ADA</dd><dt>Transaction fee</dt><dd>{formatAmount(draft.feeLovelace, 6)} ADA</dd>{draft.collateral && <><dt>Collateral at risk</dt><dd>{formatAmount(draft.collateral.atRiskLovelace, 6)} ADA</dd></>}<dt>Preparation expires in</dt><dd><span role="timer">{remaining > 0 ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}` : "Expired"}</span></dd></dl>
      {(draft.operation === "dispute" || draft.operation === "resolve") && <p className="message warning">{explain}</p>}
      {!remaining && !submitted && <p className="message warning">This preparation expired. Close this review, refresh the deposit and prepare a new transaction for both participants to sign.</p>}
      {draft.network !== network && <p className="message error">This preparation belongs to a different network.</p>}
      <h3 className="review-heading">Required signatures</h3><ul className="signer-list" aria-live="polite">{draft.requiredSigners.map(({ keyHash }) => {
        const signerRole = (["renter", "provider"] as const).find((item) => paymentKeyHash(draft.terms[item]) === keyHash);
        const title = signerRole ? roles[signerRole] : keyHash === identity?.keyHash ? `${identity.name}` : short(keyHash);
        return <li key={keyHash}><span><Wallet size={16} /> {title}</span><span><strong className={witnesses[keyHash] ? "signed" : ""}>{witnesses[keyHash] ? "Witness collected" : "Pending"}</strong>
        {witnesses[keyHash] && !submitted && <button className="icon-button" aria-label={`Remove witness for ${title}`} disabled={busy} onClick={() => setWitnesses((current) => { const next = { ...current }; delete next[keyHash]; return next; })}><X size={13} /></button>}</span></li>;
      })}</ul>
      {localDemo && !submitted && <div className="role-switch review-roles" role="group" aria-label="Signing as">{(["renter", "provider"] as const).map((item) => <button key={item} aria-pressed={role === item} onClick={() => setRole(item)}>{roles[item]}</button>)}</div>}
      {!localDemo && !submitted && <button className="button secondary compact" onClick={() => openWallet(true)}><Wallet size={16} /> {identity ? "Switch signing wallet" : "Connect wallet to sign"}</button>}
      <div className="action-row"><button className="button secondary compact" onClick={() => {
        const url = new URL(window.location.pathname, window.location.origin); url.searchParams.set("prepare", draft.bodyHash); void copy(url.toString());
      }}><Link2 size={16} /> Share preparation</button>
      {ownWitness && !localDemo && <button className="button secondary compact" onClick={() => void copy(JSON.stringify(ownWitness))}><Clipboard size={16} /> Copy my witness</button>}</div>
      {shared && <label>Shared value<input readOnly value={shared} onFocus={(event) => event.target.select()} /></label>}
      {!localDemo && !submitted && <form className="witness-import" onSubmit={(event) => { event.preventDefault(); void task(async () => {
        if (!remaining) throw new Error("The preparation expired.");
        const witness = validateWitness(draft, JSON.parse(imported)); setWitnesses((existing) => ({ ...existing, [witness.keyHash]: witness })); setImported("");
      }); }}><label>Import participant witness<textarea value={imported} onChange={(event) => setImported(event.target.value)} maxLength={17_000} rows={2} /></label><button className="button secondary compact" disabled={!imported || !remaining}>Import witness</button></form>}
      <details className="technical"><summary>Inspect transaction</summary><dl><dt>Body hash</dt><dd>{draft.bodyHash}</dd><dt>Deposit reference</dt><dd>{draft.depositId}</dd><dt>Current escrow UTxO</dt><dd>{draft.currentRef ?? "Funding"}</dd><dt>Asset</dt><dd>{draft.terms.asset.policyId} / {draft.terms.asset.assetName}</dd><dt>Payer</dt><dd>{draft.payer}</dd><dt>Payer inputs</dt><dd>{draft.payerInputs.join(", ")}</dd><dt>Collateral inputs</dt><dd>{draft.collateral?.inputs.join(", ") ?? "None"}</dd><dt>Valid until slot</dt><dd>{draft.validity.invalidHereafter}</dd><dt>Unsigned CBOR</dt><dd>{draft.unsignedCbor}</dd></dl></details>
      {submitted && <p className={`message ${tx?.status === "confirmed" ? "success" : tx?.status === "invalid" ? "error" : ""}`} role="status">{tx ? confirmationText(tx) : "Checking transaction confirmation…"}</p>}
      <div className="form-footer review-footer">
        {tx?.status === "confirmed" ? <button className="button primary" onClick={openConfirmed}>View confirmed deposit <ArrowRight size={17} /></button> : <>
          <button className="button secondary" disabled={busy || !canSign || Boolean(ownWitness) || !remaining || !networkOkay || submitted} onClick={sign}>{ownWitness ? "Signed" : busy ? "Working…" : "Sign transaction"}</button>
          <button className="button primary" disabled={busy || !canSubmit || !remaining || !networkOkay || Boolean(submitted && tx?.status !== "unconfirmed")} onClick={submit}>Submit transaction</button>
        </>}
      </div>
      </Modal>}
  </div>;
}
