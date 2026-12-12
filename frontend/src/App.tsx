import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, ArrowDownLeft, ArrowLeft, ArrowRight, Check, ChevronRight, CircleHelp, Clipboard, Clock3, Coins, LayoutDashboard, Link2, Plus, RefreshCw, Shield, ShieldCheck, Wallet, X } from "lucide-react";
import { RequestError, type Client, type Confirmation, type DemoAdapter, type DepositView, type Identity, type Preparation, type Readiness, type Role, type Transition, type WalletBalance } from "./api";
import { activities, assetDisplay, confirmationText, eligibleActions, formatAmount, hashPattern, networkLabels, operations, parseAmount, refPattern, roles, secondsRemaining, short, states, validateWitness, type Witness } from "./model";
import { connectWallet, discoverWallets, paymentKeyHash, type Signer } from "./wallet";
import { DepositTimeline, HistoryDetails, nextDepositAction, ReferenceValue } from "./DepositPresentation";
import { useParticipantDeposits } from "./useParticipantDeposits";

type Screen = "overview" | "deposits" | "activity";
type SavedDeposit = { id: string; label: string };
type Result = { view?: DepositView; issue?: string; checkedAt: number };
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
  const [signedKeys, setSignedKeys] = useState<string[]>([]);
  const [draftProblem, setDraftProblem] = useState<"expired" | "stale" | "missing">();
  const [recovery, setRecovery] = useState<"checking" | "available" | "unavailable" | "retry">("checking");
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const [imported, setImported] = useState("");
  const [tx, setTx] = useState<Confirmation>();
  const [submitted, setSubmitted] = useState(false);
  const [now, setNow] = useState(() => performance.now());
  const [shared, setShared] = useState("");
  const [form, setForm] = useState({ label: "", provider: "", amount: "" });
  const [reference, setReference] = useState("");
  const [shareHash, setShareHash] = useState("");
  const [balance, setBalance] = useState<WalletBalance>();
  const [balanceIssue, setBalanceIssue] = useState(false);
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
  const walletAddress = identity?.address;
  const directory = useParticipantDeposits(client, matchingNetwork ? ready : undefined, walletAddress);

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
  useEffect(() => {
    refreshVersion.current += 1;
    setSaved(storageKey ? savedDeposits(storageKey) : []); setResults({}); setSelection(undefined); setLoading(false);
  }, [storageKey]);
  useEffect(() => {
    if (dialog !== "wallet" || !walletAddress) return;
    let active = true;
    setBalance(undefined); setBalanceIssue(false);
    void client.balance(walletAddress).then((value) => {
      if (active && value.address === walletAddress && value.network === network &&
          value.asset.policyId === ready?.asset.policyId && value.asset.assetName === ready?.asset.assetName) setBalance(value);
      else if (active) setBalanceIssue(true);
    }).catch(() => { if (active) setBalanceIssue(true); });
    return () => { active = false; };
  }, [client, dialog, walletAddress, network, ready?.asset.policyId, ready?.asset.assetName]);

  const refresh = useCallback(async (items: SavedDeposit[]) => {
    const version = ++refreshVersion.current;
    setLoading(Boolean(items.length));
    const checkedAt = performance.now();
    for (let offset = 0; offset < items.length; offset += 4) {
      const entries = await Promise.all(items.slice(offset, offset + 4).map(async ({ id }) => {
        try { return [id, { view: await client.deposit(id), checkedAt }] as const; }
        catch (error) { return [id, { issue: readError(error), checkedAt }] as const; }
      }));
      if (version !== refreshVersion.current) return;
      setResults(previous => ({ ...previous, ...Object.fromEntries(entries) }));
    }
    setLoading(false);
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
    setDraft(prepared); setDraftLabel(label); setWitnesses({}); setSignedKeys([]); setDraftProblem(undefined); setRecovery("checking"); setImported(""); setTx(undefined);
    setSubmitted(false); setNow(performance.now()); setShared(""); setDialog("review");
  }

  async function task(work: () => Promise<void>) {
    setBusy(true); setIssue(""); setNotice("");
    try { await work(); }
    catch (error) {
      if (error instanceof RequestError && dialog === "review") {
        if (error.code === "PREPARATION_EXPIRED") setDraftProblem("expired");
        if (["STALE_PLAN", "INVALID_STATE"].includes(error.code)) setDraftProblem("stale");
        if (error.code === "PLAN_NOT_FOUND") setDraftProblem("missing");
      }
      setIssue(readError(error));
    }
    finally { setBusy(false); }
  }

  function accessFor(prepared: Preparation) {
    return prepared.authorizationToken ? { depositId: prepared.depositId, token: prepared.authorizationToken } : undefined;
  }

  async function recover(value: string) {
    const hashOnly = hashPattern.test(value);
    if (hashOnly) { showDraft(await client.preparation(value)); return; }
    let code = value;
    if (/^https?:\/\//.test(value)) {
      const url = new URL(value);
      if (url.origin !== window.location.origin) throw new Error("Open a preparation from this GauchoBond workspace.");
      const hash = url.searchParams.get("prepare") ?? "";
      const scope = new URLSearchParams(url.hash.slice(1)).get("authorization");
      if (!scope && hashPattern.test(hash)) { showDraft(await client.preparation(hash)); return; }
      code = `${hash}.${scope ?? ""}`;
    }
    const [hash, depositId, token, ...extra] = code.split(".");
    if (!hashPattern.test(hash) || !refPattern.test(depositId ?? "") || !hashPattern.test(token ?? "") || extra.length) {
      throw new Error("Enter a valid preparation link or sharing code.");
    }
    const progress = await client.authorization(hash, { depositId, token });
    if (progress.preparation.depositId !== depositId || progress.preparation.bodyHash !== hash || progress.preparation.network !== network) {
      throw new Error("This preparation does not match the deposit or network.");
    }
    showDraft({ ...progress.preparation, authorizationToken: token });
    setSignedKeys(progress.signedKeys);
    if (progress.phase === "expired") setDraftProblem("expired");
    if (progress.phase === "submitted" || progress.phase === "expired") {
      setSubmitted(progress.phase === "submitted");
      const result = await client.confirmation(hash);
      setTx(result);
      if (["submitted", "confirmed"].includes(result.status)) setSubmitted(true);
    }
  }

  const sharedHash = useRef(new URLSearchParams(window.location.search).has("prepare") ? window.location.href : null);
  useEffect(() => {
    if (!networkOkay || !sharedHash.current) return;
    const value = sharedHash.current;
    sharedHash.current = null;
    void task(() => recover(value));
  }, [client, networkOkay]);

  useEffect(() => {
    if (!draft || dialog !== "review") return;
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, [draft, dialog]);
  const checking = draft && submitted && tx?.status !== "confirmed" && tx?.status !== "invalid";
  useEffect(() => {
    if (!draft || !draft.authorizationToken || dialog !== "review" || submitted || tx?.status === "confirmed") return;
    const access = { depositId: draft.depositId, token: draft.authorizationToken };
    let active = true;
    const timer = setInterval(async () => {
      try {
        const progress = await client.authorization(draft.bodyHash, access);
        if (!active) return;
        setSignedKeys((previous) => [...new Set([...previous, ...progress.signedKeys])]);
        if (progress.phase === "expired") setDraftProblem("expired");
        if (progress.phase === "submitted") setSubmitted(true);
      } catch (error) {
        if (active && error instanceof RequestError && error.code === "PLAN_NOT_FOUND") setDraftProblem("missing");
        // Transient errors do not establish expiry or stale inputs.
      }
    }, 2500);
    return () => { active = false; clearInterval(timer); };
  }, [client, dialog, draft, submitted, tx?.status]);
  useEffect(() => {
    if (!draft || !checking || dialog !== "review") return;
    let active = true;
    const update = async () => {
      try {
        const result = await client.confirmation(draft.bodyHash);
        if (active) {
          setTx(result);
          if (result.status === "confirmed") { setIssue(""); setNotice(""); }
        }
      } catch (error) { if (active) setIssue(readError(error)); }
    };
    const timer = setInterval(() => void update(), draft.network === "local" ? 1500 : 8_000);
    return () => { active = false; clearInterval(timer); };
  }, [checking, client, dialog, draft]);

  const select = (id: string) => { setSelection(id); setIssue(""); setNotice(""); setShared(""); };
  const navigate = (tab: Screen) => { setScreen(tab); setSelection(undefined); setIssue(""); setNotice(""); };
  const open = (type: typeof dialog) => { setDialog(type); setIssue(""); setNotice(""); setShared(""); };
  const close = () => { if (!busy) open(dialog === "wallet" && resumeReview.current ? "review" : undefined); };
  const openWallet = (resume = false) => { resumeReview.current = resume; setWalletOptions(discoverWallets()); open("wallet"); };
  const create = () => { if (!identity) openWallet(); else open("create"); };

  const loadPlan = (event: FormEvent) => {
    event.preventDefault();
    void task(() => recover(shareHash.trim()));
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
    if (!draft || !identity || submitted || draftProblem || !canSign || !networkOkay || draft.network !== network || !secondsRemaining(draft, performance.now(), ready)) throw new Error("This preparation is unavailable for signing.");
    const latest = await client.preparation(draft.bodyHash);
    if (latest.unsignedCbor !== draft.unsignedCbor || latest.expiresAt !== draft.expiresAt) throw new RequestError("STALE_PLAN", "The preparation changed. Open a fresh review and collect new witnesses.");
    const access = accessFor(draft);
    const witnessSet = localDemo ? await localDemo.sign(role, draft.bodyHash, access) : await wallet?.sign(draft);
    const witness = validateWitness(draft, { bodyHash: draft.bodyHash, keyHash: identity.keyHash, witnessSet });
    if (access) {
      const progress = await client.authorization(draft.bodyHash, { ...access, witnessSet: witness.witnessSet });
      setSignedKeys((previous) => [...new Set([...previous, ...progress.signedKeys])]);
    } else setWitnesses((existing) => ({ ...existing, [witness.keyHash]: witness }));
  });

  const submit = () => void task(async () => {
    if (!draft || !networkOkay || draftProblem || !canSubmit || draft.network !== network || !secondsRemaining(draft, performance.now(), ready)) throw new Error("This preparation is unavailable for submission.");
    const authorization = accessFor(draft);
    const body = authorization ? { bodyHash: draft.bodyHash, authorization } : { bodyHash: draft.bodyHash, witnessSets: draft.requiredSigners.map(({ keyHash }) => witnesses[keyHash].witnessSet) };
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

  const prepareAgain = () => void task(async () => {
    if (!draft || !identity || !networkOkay) throw new Error("Connect an eligible participant before preparing again.");
    const confirmation = await client.confirmation(draft.bodyHash);
    if (confirmation.status === "confirmed" || confirmation.status === "submitted") {
      setSubmitted(true); setTx(confirmation); return;
    }
    if (submitted && confirmation.status === "unconfirmed" && (await client.ready()).slot < draft.validity.invalidHereafter) {
      throw new Error("The earlier submission may still confirm. Wait for its valid-until slot before replacing it.");
    }
    let prepared: Preparation;
    if (draft.operation === "fund") {
      if (identity.address !== draft.terms.renter) throw new Error("The renter must prepare this deposit again.");
      const { renter, provider, quantity, reserveLovelace } = draft.terms;
      prepared = localDemo ? await localDemo.fund(quantity) : await client.fund({ renter, provider, quantity, reserveLovelace });
    } else {
      const current = await client.deposit(draft.depositId);
      setResults((previous) => ({ ...previous, [current.id]: { view: current, checkedAt: performance.now() } }));
      if (!current.currentRef || !eligibleActions(current, identity).includes(draft.operation)) throw new Error("This action is no longer available. Close the review to see the current deposit state.");
      prepared = localDemo ? await localDemo.prepare(role, current.id, draft.operation, current.currentRef)
        : await client.prepare(current.id, draft.operation, { payer: identity.address, currentRef: current.currentRef });
    }
    if (prepared.bodyHash === draft.bodyHash) throw new Error("Wait for the chain tip to advance, then select Prepare again.");
    showDraft(prepared, draftLabel);
    setNotice("New preparation ready. Collect fresh signatures for this transaction.");
  });

  const checkTiming = () => void task(async () => {
    if (!draft) return;
    const latest = await client.preparation(draft.bodyHash);
    if (latest.unsignedCbor !== draft.unsignedCbor || latest.expiresAt !== draft.expiresAt) throw new RequestError("STALE_PLAN", "The preparation changed. Open a fresh review and collect new witnesses.");
    setDraft({ ...draft, deadline: latest.deadline });
    setNow(performance.now());
  });

  const openConfirmed = () => {
    if (!draft) return;
    addDeposit(draft.depositId, draftLabel); select(draft.depositId); void refresh([{ id: draft.depositId, label: draftLabel }]);
    void directory.load();
    setDialog(undefined); setNotice("Transaction confirmed on chain.");
  };

  async function copy(value: string) {
    setShared(value);
    try { await navigator.clipboard.writeText(value); setNotice("Copied to clipboard."); }
    catch { setNotice("Copy the value shown below."); }
  }

  const copiedValue = shared && <label className="copy-value">Shared value<input readOnly value={shared} onFocus={(event) => event.target.select()} /></label>;
  const referenceValue = (label: string, value: string) => <ReferenceValue label={label} value={value} copy={(text) => void copy(text)} />;

  const tracked = new Map(saved.map(item => [item.id, item]));
  const views = { ...results };
  for (const [id, entry] of directory.entries) {
    if (!tracked.has(id)) tracked.set(id, { id, label: "" });
    if ((views[id]?.checkedAt ?? -1) < entry.checkedAt) views[id] = entry;
  }
  const listed = [...tracked.values()];
  const values = listed.flatMap(({ id, label }) => views[id]?.view ? [{ view: views[id].view!, label }] : []);
  const active = values.filter(({ view }) => view.currentRef && view.terms && (!walletAddress || [view.terms.renter, view.terms.provider].includes(walletAddress)));
  const total = active.reduce((sum, { view }) => sum + BigInt(view.terms!.quantity), 0n);
  const actionCount = active.filter(({ view }) => eligibleActions(view, identity).length > 0).length;
  const discoveringIdentity = Boolean(localDemo && !walletAddress);
  const summaryReady = networkOkay && !discoveringIdentity && (walletAddress ? directory.ready : !loading && saved.every(({ id }) => views[id]?.view));
  const recent = values.flatMap(({ view, label }) => view.history.slice().reverse().map((step) => ({ ...step, id: view.id, label })))
    .sort((first, second) => (second.confirmedAt ?? "").localeCompare(first.confirmedAt ?? ""));
  const detail = selection ? views[selection]?.view : undefined;
  const selectedLabel = saved.find(({ id }) => id === selection)?.label;
  const remaining = draft ? secondsRemaining(draft, now, ready) : null;
  const expiredOnChain = Boolean(draft && ready && ready.network === draft.network && ready.slot >= draft.validity.invalidHereafter);
  const canUseDraft = !draftProblem && remaining !== null && remaining > 0;
  const needsRecovery = Boolean(draft && dialog === "review" && (((draftProblem || remaining === 0) && !submitted) ||
    (submitted && tx?.status === "unconfirmed" && expiredOnChain) || tx?.status === "invalid"));
  useEffect(() => {
    if (!draft || !needsRecovery) return;
    let active = true;
    setRecovery("checking");
    void (async () => {
      try {
        const confirmation = await client.confirmation(draft.bodyHash);
        if (!active) return;
        if (confirmation.status === "submitted" || confirmation.status === "confirmed") {
          setTx(confirmation); setSubmitted(true); setIssue(""); setNotice(""); return;
        }
        if (draft.operation === "fund") { setRecovery(walletAddress === draft.terms.renter ? "available" : "unavailable"); return; }
        const current = await client.deposit(draft.depositId);
        if (active) {
          setResults((previous) => ({ ...previous, [current.id]: { view: current, checkedAt: performance.now() } }));
          setRecovery(walletAddress && eligibleActions(current, { address: walletAddress }).includes(draft.operation) ? "available" : "unavailable");
        }
      } catch { if (active) setRecovery("retry"); }
    })();
    return () => { active = false; };
  }, [draft, needsRecovery, client, walletAddress, recoveryAttempt]);
  const canSign = draft && identity && (!localDemo || draft.authorizationToken) && draft.network === network && draft.requiredSigners.some(({ keyHash }) => keyHash === identity.keyHash);
  const collected = new Set([...signedKeys, ...Object.keys(witnesses)]);
  const ownWitness = identity ? witnesses[identity.keyHash] : undefined;
  const ownSigned = Boolean(identity && collected.has(identity.keyHash));
  const canSubmit = draft && draft.requiredSigners.every(({ keyHash }) => collected.has(keyHash));
  const networkLabel = network ? networkLabels[network] : "Network unavailable";
  const providerDemo = Boolean(localDemo && role === "provider");
  const currentScreen = selection ? "deposits" : screen;
  const currentDraft = draft && draft.depositId === detail?.id ? draft : undefined;
  const signerTitles = draft?.requiredSigners.map(({ keyHash }) => {
    const participant = (["renter", "provider"] as const).find((item) => paymentKeyHash(draft.terms[item]) === keyHash);
    return { keyHash, title: participant ? roles[participant] : short(keyHash) };
  }) ?? [];
  const nextSigner = signerTitles.find(({ keyHash }) => !collected.has(keyHash));
  const settled = detail?.state === "settled";

  const activityList = (limit = Infinity) => recent.length ? <ul className="activity-list">
    {recent.slice(0, limit).map((step) => <li key={step.transactionHash}><div className="activity-icon"><Check size={14} /></div><div><button className="text-button" onClick={() => select(step.id)}>{activities[step.operation]}</button><small>{step.label || short(step.transactionHash)}</small></div></li>)}
  </ul> : <div className="activity-empty"><Clock3 size={20} /><p>Confirmed transactions will appear here.</p></div>;

  const depositList = <section className="panel deposit-panel" aria-labelledby="deposits-title">
    <div className="panel-heading"><div><h2 id="deposits-title">Your deposits</h2><p>{walletAddress ? "Registered deposits for this address and references tracked here." : "Deposits tracked in this browser."}</p></div><button className="button secondary compact" onClick={() => open("track")}><Link2 size={16} /> Track deposit</button></div>
    {directory.issue && <p className="list-status" role="status">{directory.issue} <button className="text-button" onClick={() => void directory.load()}>Retry deposit search</button></p>}
    {(loading || (!directory.ready && directory.loading) || discoveringIdentity) && <p className="list-status" role="status">Loading deposits…</p>}
    {listed.length ? <div className="table-scroll"><table><thead><tr><th>Rental reference</th><th>Deposit amount</th><th>Status</th><th><span className="sr-only">View</span></th></tr></thead>
      <tbody>{listed.map(({ id, label }) => { const result = views[id]; return <tr key={id}>
        <td><strong>{label || "Security deposit"}</strong><small>{short(id)}</small></td>
        <td>{result?.view?.terms ? <><strong>{formatAmount(result.view.terms.quantity, display.decimals)} {display.symbol}</strong><small>{result.view.state === "settled" ? "Refunded" : "Protected"}</small></> : "—"}</td>
        <td>{result?.view ? <Status state={result.view.state} /> : <small>{result?.issue ? "Unavailable" : "Loading…"}</small>}</td>
        <td><button className="icon-button" aria-label={`View ${label || ("deposit " + short(id))}`} onClick={() => select(id)}><ChevronRight size={17} /></button></td>
      </tr>; })}</tbody></table></div>
      : !loading && directory.ready && !discoveringIdentity && <Empty title={directory.nextPage ? "No matches on this page" : "No deposits yet"}><p>{providerDemo ? "Confirmed registered deposits for this address appear here. Use Track deposit if you already have a funding reference." : "Create a deposit or track one using its funding reference."}</p>{!providerDemo && <button className="button primary compact" onClick={create} disabled={!networkOkay}><Plus size={17} /> Create deposit</button>}</Empty>}
    {directory.nextPage && <p className="list-status"><button className="button secondary compact" disabled={directory.loading} onClick={() => void directory.load(directory.nextPage!)}>Load older registered deposits</button></p>}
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
        <div className="header-actions"><button className="icon-button mobile-help" aria-label="How it works" onClick={() => open("help")}><CircleHelp size={18} /></button><span className={`network ${networkOkay ? "online" : ""}`}><span />{networkLabel}</span>
          <button className="button secondary compact wallet-button" onClick={() => openWallet()}><Wallet size={17} />{identity?.name ?? "Connect wallet"}</button></div>
      </header>
      <main>
        {!ready && !serviceIssue && <p className="message" role="status">Connecting to the escrow API…</p>}
        {serviceIssue && <div className="message error" role="alert">{serviceIssue} <button className="text-button" onClick={() => void loadReadiness()}>Retry connection</button></div>}
        {ready && !matchingNetwork && <p className="message error" role="alert">The API network differs from the configured frontend network.</p>}
        {demo && ready && !localDemo && <p className="message error" role="alert">Demo signing requires the local devnet.</p>}
        {localDemo && <div className="demo-banner"><div><span className="demo-tag">LOCAL DEMO</span> <span>Test identities and mock funds</span></div><div className="role-switch" role="group" aria-label="Demo participant">{(["renter", "provider"] as const).map((item) => <button key={item} aria-pressed={role === item} onClick={() => setRole(item)}>{roles[item]}</button>)}</div></div>}
        {!dialog && <>{errors}{feedback}{copiedValue}</>}
        {selection ? <>
          <button className="text-button back" onClick={() => navigate("deposits")}><ArrowLeft size={16} /> All deposits</button>
          <section className="panel detail"><div className="panel-heading"><div><h1>{selectedLabel || "Security deposit"}</h1><p>{selectedLabel === undefined ? short(selection) : "Deposit details"}</p></div><button className="button secondary compact" onClick={() => void refresh([{ id: selection, label: selectedLabel ?? "" }])} disabled={loading}><RefreshCw size={16} /> Refresh</button></div>
            {directory.issue && directory.entries.has(selection) && <p className="message warning" role="status">Automatic refresh is unavailable. Select Refresh to check this deposit directly.</p>}
            {detail ? <><div className="detail-amount"><div><small>{settled ? "Refunded amount" : detail.state === "pending" ? "Deposit amount" : "Protected amount"}</small><strong>{detail.terms ? `${formatAmount(detail.terms.quantity, display.decimals)} ${display.symbol}` : "Unavailable"}</strong><span>{settled ? "Returned ADA reserve" : "Refundable ADA reserve"}{detail.terms ? ` · ${formatAmount(detail.terms.reserveLovelace, 6)} ADA` : " · Unavailable"}</span></div><Status state={detail.state} /></div>
              {detail.state === "disputed" && <p className="message warning">The deposit remains protected. {explain}</p>}
              {detail.state === "pending" && <p className="message">Funding is awaiting confirmation. Refresh to check the chain.</p>}
              {settled && <p className="message success"><Check size={16} /> {detail.history.at(-1)?.operation === "resolve" ? "Dispute resolved by mutual agreement." : "Refund completed."} The full deposit and ADA reserve have been returned to the renter.</p>}
              {!settled && <p className="muted next-action">{nextDepositAction(detail, identity)}</p>}
              <div className="action-row">{eligibleActions(detail, identity).map((operation) => <button key={operation} className={`button ${operation === "dispute" ? "secondary" : "primary"}`} disabled={busy || !networkOkay} onClick={() => prepareTransition(detail, operation)}>{operations[operation]}</button>)}</div>
              {currentDraft && tx?.status !== "confirmed" && !settled && <button className="button secondary compact resume-preparation" onClick={() => open("review")}>Resume preparation</button>}
              <DepositTimeline deposit={detail} draft={canUseDraft || submitted ? currentDraft : undefined} collected={collected.size} pending={submitted} status={tx?.status} />
              <details className="technical"><summary>Transaction details</summary><p className="muted">Share the original funding reference to track this deposit. The rental label stays in this browser.</p><dl>
                <dt>Deposit ID</dt><dd>{referenceValue("deposit identifier", detail.id)}</dd>
                <dt>Original funding reference</dt><dd>{referenceValue("original funding reference", detail.id)}</dd>
                <dt>Funding transaction</dt><dd>{referenceValue("funding transaction hash", detail.id.split("#")[0])}</dd>
                <dt>Current escrow UTxO</dt><dd>{detail.currentRef ? referenceValue("current escrow UTxO", detail.currentRef) : "None"}</dd>
                <dt>Settlement output</dt><dd>{detail.settlementRef ? referenceValue("settlement output reference", detail.settlementRef) : "Pending settlement"}</dd>
                {detail.terms && <><dt>Renter</dt><dd>{referenceValue("renter address", detail.terms.renter)}</dd><dt>Rental provider</dt><dd>{referenceValue("rental provider address", detail.terms.provider)}</dd>
                <dt>Asset policy and name</dt><dd>{detail.terms.asset.policyId} / {detail.terms.asset.assetName || "Empty name"}</dd></>}
              </dl></details>
              <h2 className="history-title">Transaction history</h2><ul className="history-list">{detail.history.map((step) => <HistoryDetails key={step.transactionHash} entry={step} deposit={detail} network={network} {...display} copy={(value) => void copy(value)} />)}</ul>
            </> : <p className="message" role="status">{views[selection]?.issue || "Checking the deposit on chain…"}</p>}
          </section></> : screen === "activity" ? <section className="panel main-activity"><div className="panel-heading"><div><h1>Activity</h1><p>Confirmed transactions for the deposits shown in this workspace.</p></div></div>{recent.length ? <ul className="history-list activity-history">{recent.map((step) => <HistoryDetails key={step.transactionHash} entry={step} deposit={views[step.id].view!} network={network} {...display} copy={(value) => void copy(value)} openDeposit={() => select(step.id)} />)}</ul> : activityList()}</section> : <>
          {screen === "overview" ? <><section className="hero"><div className="hero-content"><span className="hero-label"><ShieldCheck size={17} /> Vehicle rental escrow</span><h1>Secure deposits.<br />No credit card.</h1><p>Create and manage refundable security deposits for vehicle rentals.</p><div className="hero-actions">{providerDemo ? <button className="button hero-primary" onClick={() => navigate("deposits")}><Shield size={19} /> View deposits</button> : <button className="button hero-primary" onClick={create} disabled={!networkOkay}><Plus size={19} /> New deposit</button>}<button className="button hero-secondary" onClick={() => open("track")}>Track a deposit <ArrowRight size={17} /></button></div></div></section>
          <section className="stats" aria-label="Deposit summary">{[
            { label: "Protected balance", icon: Coins, value: summaryReady ? `${formatAmount(total.toString(), display.decimals)} ${display.symbol}` : "—", hint: walletAddress ? "For this address, shown deposits" : "Tracked in this browser" },
            { label: "Active deposits", icon: ShieldCheck, value: summaryReady ? active.length : "—", hint: "Funded, returned or disputed" },
            { label: "Available actions", icon: ArrowDownLeft, value: summaryReady ? actionCount : "—", hint: "For this participant" },
          ].map(({ label, icon: Icon, value, hint }) => <div className="panel stat" key={label}><div><h2>{label}</h2><span className="stat-icon"><Icon size={18} /></span></div><strong>{value}</strong><small>{hint}</small></div>)}</section></> : <div className="section-title"><div><h1>Deposits</h1><p>Manage your vehicle rental guarantees.</p></div>{!providerDemo && <button className="button primary" onClick={create} disabled={!networkOkay}><Plus size={19} /> New deposit</button>}</div>}
          <div className={screen === "overview" ? "dashboard-grid" : ""}>{depositList}{screen === "overview" && <aside className="panel activity-panel"><div className="panel-heading"><div><h2>Recent activity</h2><p>Confirmed on chain</p></div><Activity size={19} /></div>{activityList(4)}<button className="text-button activity-more" onClick={() => navigate("activity")}>View activity <ArrowRight size={15} /></button></aside>}</div>
        </>}
        <footer><span>GauchoBond</span><span>Vehicle rental security deposits</span></footer>
      </main>
    </div>

    {dialog === "wallet" && <Modal title={localDemo ? `Demo wallet · ${roles[role]}` : "Connect wallet"} close={close}>{errors}{feedback}
      {localDemo ? <p className="muted">This disposable wallet uses local test funds.</p> : <>
      {wallet && <button className="button secondary" onClick={() => { setWallet(undefined); close(); }}>Disconnect</button>}
      {walletOptions.length ? <div className="wallet-options">{walletOptions.map(([id, extension]) => <button key={id} className="button secondary" disabled={busy} onClick={() => void task(async () => { setWallet(await connectWallet(extension)); setDialog(resumeReview.current ? "review" : undefined); })}><Wallet size={18} /> {extension.name}</button>)}</div> : <p className="muted">No CIP-30 wallet is available in this browser. Open the workspace in a browser with a compatible wallet.</p>}
      <p className="muted">Select the workspace's test network in the wallet before signing.</p></>}
      {identity && <section className="wallet-info" aria-label="Wallet information">
        <dl className="review-grid"><dt>Participant</dt><dd>{localDemo ? roles[role] : detail?.terms?.renter === identity.address ? roles.renter : detail?.terms?.provider === identity.address ? roles.provider : identity.name}</dd><dt>Network</dt><dd>{networkLabel}</dd></dl>
        <strong>Public wallet address</strong>{referenceValue("wallet address", identity.address)}
        {balance?.address === identity.address ? <dl className="wallet-balances">
          <div><dt>Wallet-held test asset</dt><dd>{formatAmount(balance.quantity, display.decimals)} {display.symbol}</dd></div>
          <div><dt>Wallet-held ADA</dt><dd>{formatAmount(balance.lovelace, 6)} ADA</dd></div>
          <div><dt>ADA-only outputs</dt><dd>{formatAmount(balance.adaOnlyLovelace, 6)} ADA</dd></div>
        </dl> : balanceIssue ? <p role="status">Wallet balances unavailable. Reopen this wallet to retry.</p> : <p role="status">Loading wallet balances…</p>}
        <p className="muted">Balances cover this public address. They exclude escrow and may include ADA available for collateral or inputs reserved by a pending transaction.</p>
      </section>}{copiedValue}</Modal>}

    {dialog === "create" && <Modal title="Create security deposit" close={close}><p className="muted">Review the amount and fees before signing with the renter's wallet.</p>{errors}{feedback}<form onSubmit={prepareFunding}>
      <label>Rental reference<input required maxLength={60} value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder="e.g. Rental 1042" /><small>Saved in this browser only.</small></label>
      <label>Renter address<input readOnly value={identity?.address ?? ""} /></label>
      <label>Rental provider address<input required maxLength={120} readOnly={Boolean(localDemo)} value={localDemo ? identities?.provider.address ?? "" : form.provider} onChange={(event) => setForm({ ...form, provider: event.target.value })} placeholder="addr_test1…" /></label>
      <label>Deposit amount <small>{display.symbol}</small><input required inputMode="decimal" maxLength={60} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="0.00" /></label>
      <div className="form-footer"><span>Plus a refundable 4 ADA reserve</span><button className="button primary" disabled={busy || !networkOkay}>{busy ? "Preparing…" : "Review deposit"} <ArrowRight size={17} /></button></div>
    </form></Modal>}

    {dialog === "track" && <Modal title="Track a deposit" close={close}>{errors}{feedback}<form onSubmit={(event) => { event.preventDefault(); void task(async () => {
      const id = reference.trim(); if (!refPattern.test(id)) throw new Error("Enter a funding reference in transaction hash#index form.");
      const view = await client.deposit(id); setResults((existing) => ({ ...existing, [id]: { view, checkedAt: performance.now() } })); addDeposit(id); select(id); setDialog(undefined);
    }); }}><label>Funding reference<input required maxLength={76} value={reference} onChange={(event) => setReference(event.target.value)} placeholder="Transaction hash#index" /></label><button className="button primary" disabled={busy || !networkOkay}>{busy ? "Checking…" : "Find deposit"}</button></form>
    <form className="alternate-form" onSubmit={loadPlan}><label>Preparation link or sharing code<input value={shareHash} onChange={(event) => setShareHash(event.target.value)} maxLength={550} required placeholder="Paste the link received from a participant" /></label><small>Use the private sharing link to recover approval progress. A funding reference only tracks the deposit.</small><button className="button secondary" disabled={busy || !networkOkay}>Open preparation</button></form></Modal>}

    {dialog === "help" && <Modal title="How it works" close={close}>
      <ol className="help-steps guided-steps">
        <li><ShieldCheck size={21} /><div><strong>Secure your deposit</strong><p>The renter locks the test asset and a refundable ADA reserve in the GauchoBond smart contract.</p></div></li>
        <li><Check size={21} /><div><strong>Return the vehicle</strong><p>The rental provider confirms the vehicle return on chain.</p></div></li>
        <li><Wallet size={21} /><div><strong>Approve the refund</strong><p>Both participants review and sign the same preparation. Submit once both signatures are collected.</p></div></li>
        <li><Coins size={21} /><div><strong>Receive the funds</strong><p>After confirmation, the renter receives the full protected asset and refundable ADA reserve.</p></div></li>
      </ol>
      <div className="message warning"><div><strong>If there is a dispute</strong><p>Either participant can open a dispute. The funds stay in escrow. {explain}</p></div></div>
    </Modal>}

    {dialog === "review" && draft && <Modal title={operations[draft.operation]} close={close}>{errors}{feedback}
      <div className="review-amount"><div><small>{draft.operation === "refund" || draft.operation === "resolve" ? tx?.status === "confirmed" ? "Refunded amount" : "Amount to return" : "Deposit amount"}</small><strong>{formatAmount(draft.terms.quantity, display.decimals)} {display.symbol}</strong></div><span>{networkLabels[draft.network]}</span></div>
      <dl className="review-grid">
        <dt>{draft.operation === "refund" || draft.operation === "resolve" ? "Refund recipient" : "Renter"}</dt><dd title={draft.terms.renter}>{short(draft.terms.renter)}</dd>
        <dt>{tx?.status === "confirmed" && (draft.operation === "refund" || draft.operation === "resolve") ? "Returned ADA reserve" : "Refundable ADA reserve"}</dt><dd>{formatAmount(draft.terms.reserveLovelace, 6)} ADA</dd>
        <dt>Network transaction fee</dt><dd>{formatAmount(draft.feeLovelace, 6)} ADA</dd>
        <dt>Fee payer</dt><dd title={draft.payer}>{draft.payer === draft.terms.renter ? roles.renter : draft.payer === draft.terms.provider ? roles.provider : short(draft.payer)}</dd>
        {draft.collateral && <><dt>Script collateral at risk</dt><dd>{formatAmount(draft.collateral.atRiskLovelace, 6)} ADA</dd></>}
        {!submitted && <><dt>Preparation expires in</dt><dd><span role="timer">{draftProblem === "stale" ? "Inputs changed" : draftProblem === "missing" ? "Unavailable" : draftProblem === "expired" || remaining === 0 ? "Expired" : remaining === null ? "Timing unavailable" : `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`}</span></dd></>}
      </dl>
      <details className="technical finance-notes"><summary>How ADA reserve, fees and collateral work</summary>
        <p>The reserve stays with the protected asset in escrow and returns to the renter on settlement. The payer funds the network fee separately to process the transaction.</p>
        <p>Script collateral comes from separate payer inputs. It can be consumed if a transaction reaches phase-2 script execution and fails there. Rejected signatures and failed preparations do not automatically consume collateral.</p>
        <p>This workspace uses test assets with no financial backing.</p>
      </details>
      {(draft.operation === "dispute" || draft.operation === "resolve") && !submitted && <p className="message warning">{explain}</p>}
      {needsRecovery && <p className="message warning" role="status">{draftProblem === "stale" ? "The transaction inputs changed." : draftProblem === "missing" ? "This preparation is no longer available." : tx?.status === "invalid" ? "The chain rejected this transaction." : "This preparation expired."} {recovery === "checking" ? "Checking the current chain state…" : recovery === "available" ? "Prepare again and collect fresh signatures." : recovery === "retry" ? "The current chain state is unavailable." : "This action is unavailable for the current deposit or participant."}</p>}
      {!submitted && !draftProblem && remaining === null && <p className="message warning" role="status">The API did not provide preparation timing. Check again before signing.</p>}
      {draft.network !== network && <p className="message error">This preparation belongs to a different network.</p>}
      {localDemo && !draft.authorizationToken && !submitted && <p className="message">Open the private link or sharing code to approve this preparation.</p>}
      {(!submitted || tx?.status !== "confirmed") && <section className="signature-panel" aria-label="Required signatures">
        <h3 className="review-heading">Required signatures</h3>
        <p className="signature-count" aria-live="polite">{collected.size}/{signerTitles.length} signatures collected</p>
        <ul className="signer-list">{signerTitles.map(({ keyHash, title }) => <li key={keyHash}>
          <span><Wallet size={16} /> {title}</span><strong className={collected.has(keyHash) ? "signed" : ""}>{collected.has(keyHash) ? "Witness collected" : "Awaiting approval"}</strong>
        </li>)}</ul>
        {!submitted && canUseDraft && <p className="muted">{nextSigner ? (nextSigner.keyHash === identity?.keyHash ? "Your signature is required." : `Next approval: ${nextSigner.title}.`) : "All required signatures are collected. Submit to confirm on chain."}</p>}
      </section>}
      {localDemo && !submitted && !canSubmit && (draft.requiredSigners.length > 1 || !canSign) && <>
        <p className="muted">Switch demo participants here, or open the shared preparation in a separate browser session.</p>
        <div className="role-switch review-roles" role="group" aria-label="Signing as">{(["renter", "provider"] as const).map((item) => <button key={item} aria-pressed={role === item} onClick={() => setRole(item)}>{roles[item]}</button>)}</div>
      </>}
      {!localDemo && !submitted && <button className="button secondary compact" onClick={() => openWallet(true)}><Wallet size={16} /> {identity ? "Switch signing wallet" : "Connect wallet to sign"}</button>}
      <div className="body-reference"><strong>Transaction body hash</strong>{referenceValue("transaction body hash", draft.bodyHash)}</div>
      {draft.authorizationToken && draft.requiredSigners.length > 1 && nextSigner && canUseDraft && !submitted && <p className="muted">Share privately so the other participant can review this exact preparation.</p>}
      <div className="action-row">
        {(canUseDraft || submitted) && <button className="button secondary compact" onClick={() => {
          const url = new URL(window.location.pathname, window.location.origin);
          url.searchParams.set("prepare", draft.bodyHash);
          if (draft.authorizationToken) url.hash = new URLSearchParams({ authorization: `${draft.depositId}.${draft.authorizationToken}` }).toString();
          void copy(url.toString());
        }}><Link2 size={16} /> Share preparation</button>}
        {draft.authorizationToken && canUseDraft && !submitted && <button className="button secondary compact" onClick={() => void copy(`${draft.bodyHash}.${draft.depositId}.${draft.authorizationToken}`)}><Clipboard size={16} /> Copy sharing code</button>}
        {ownWitness && !localDemo && <button className="button secondary compact" onClick={() => void copy(JSON.stringify(ownWitness))}><Clipboard size={16} /> Copy my witness</button>}
      </div>
      {copiedValue}
      {!draft.authorizationToken && !localDemo && !submitted && <form className="witness-import" onSubmit={(event) => { event.preventDefault(); void task(async () => {
        if (!canUseDraft) throw new Error("This preparation is unavailable for importing witnesses.");
        const witness = validateWitness(draft, JSON.parse(imported)); setWitnesses((existing) => ({ ...existing, [witness.keyHash]: witness })); setImported("");
      }); }}><label>Import participant witness<textarea value={imported} onChange={(event) => setImported(event.target.value)} maxLength={17_000} rows={2} /></label><button className="button secondary compact" disabled={!imported || !canUseDraft}>Import witness</button></form>}
      <details className="technical"><summary>Inspect transaction</summary><dl>
        <dt>Body hash</dt><dd>{draft.bodyHash}</dd><dt>Deposit reference</dt><dd>{referenceValue("preparation deposit reference", draft.depositId)}</dd>
        <dt>Current escrow UTxO</dt><dd>{draft.currentRef ? referenceValue("preparation escrow UTxO", draft.currentRef) : "Funding"}</dd>
        <dt>Asset</dt><dd>{draft.terms.asset.policyId} / {draft.terms.asset.assetName}</dd><dt>Payer address</dt><dd>{referenceValue("fee payer address", draft.payer)}</dd>
        <dt>Payer inputs</dt><dd>{draft.payerInputs.join(", ")}</dd><dt>Collateral inputs</dt><dd>{draft.collateral?.inputs.join(", ") ?? "None"}</dd>
        <dt>Valid until slot</dt><dd>{draft.validity.invalidHereafter}</dd><dt>Unsigned CBOR</dt><dd>{draft.unsignedCbor}</dd>
      </dl></details>
      {submitted && <p className={`message ${tx?.status === "confirmed" ? "success" : tx?.status === "invalid" ? "error" : ""}`} role="status">{tx ? confirmationText(tx) : "Checking transaction confirmation…"}</p>}
      <div className="form-footer review-footer">
        {tx?.status === "confirmed" ? <button className="button primary" onClick={openConfirmed}>View confirmed deposit <ArrowRight size={17} /></button> : <>
          <button className="button secondary" disabled={busy || !canSign || ownSigned || !canUseDraft || !networkOkay || submitted} onClick={sign}>{ownSigned ? "Signed" : busy ? "Working…" : "Sign transaction"}</button>
          <button className="button primary" disabled={busy || !canSubmit || !canUseDraft || !networkOkay || Boolean(submitted && tx?.status !== "unconfirmed")} onClick={submit}>Submit transaction</button>
          {!submitted && !draftProblem && remaining === null && <button className="button secondary" disabled={busy || !networkOkay} onClick={checkTiming}>Check timing</button>}
          {needsRecovery && recovery === "available" && <button className="button primary" disabled={busy || !networkOkay} onClick={prepareAgain}>Prepare again</button>}
          {needsRecovery && recovery === "retry" && <button className="button secondary" onClick={() => setRecoveryAttempt((value) => value + 1)}>Check again</button>}
        </>}
      </div>
      </Modal>}
  </div>;
}
