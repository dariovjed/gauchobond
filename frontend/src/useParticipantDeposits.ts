import { useCallback, useEffect, useRef, useState } from "react";
import type { Client, DepositView, ParticipantDeposits, Readiness } from "./api";

type Page = { data: ParticipantDeposits; checkedAt: number };
type Snapshot = { scope: string; pages: Record<number, Page>; issue?: string; loading: boolean };

export function useParticipantDeposits(client: Client, ready: Readiness | undefined, address: string | undefined) {
  const network = ready?.network;
  const policy = ready?.asset.policyId;
  const asset = ready?.asset.assetName;
  const scope = network && address ? `${network}:${policy}:${asset}:${address}` : "";
  const session = useRef<{ scope: string; loading: boolean } | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<Snapshot>();

  const load = useCallback(async (page = 1) => {
    const active = session.current;
    if (!address || !active || active.scope !== scope || active.loading) return;
    active.loading = true;
    setSnapshot(previous => previous?.scope === scope ? { ...previous, loading: true } : previous);
    const checkedAt = performance.now();
    try {
      const data = await client.participantDeposits(address, page);
      if (data.address !== address || data.network !== network || data.asset.policyId !== policy || data.asset.assetName !== asset ||
          data.deposits.some(({ terms }) => !terms || (terms.renter !== address && terms.provider !== address))) {
        throw new Error("Unexpected participant deposit scope.");
      }
      if (session.current === active) setSnapshot(previous => ({
        scope, pages: { ...(previous?.scope === scope ? previous.pages : {}), [page]: { data, checkedAt } }, loading: false,
      }));
    } catch {
      if (session.current === active) setSnapshot(previous => ({
        scope, pages: previous?.scope === scope ? previous.pages : {}, loading: false,
        issue: "Participant deposits could not be refreshed. Any listed state is from the last successful chain check.",
      }));
    } finally {
      active.loading = false;
    }
  }, [address, asset, client, network, policy, scope]);

  useEffect(() => {
    if (!scope) { session.current = undefined; return; }
    session.current = { scope, loading: false };
    setSnapshot({ scope, pages: {}, loading: true });
    void load();
    const interval = setInterval(() => void load(), network === "local" ? 6_000 : 30_000);
    return () => { session.current = undefined; clearInterval(interval); };
  }, [load, network, scope]);

  const current = snapshot?.scope === scope ? snapshot : undefined;
  const pages = Object.values(current?.pages ?? {});
  const entries = new Map<string, { view: DepositView; checkedAt: number }>();
  for (const { data, checkedAt } of pages) for (const view of data.deposits) {
    if ((entries.get(view.id)?.checkedAt ?? -1) < checkedAt) entries.set(view.id, { view, checkedAt });
  }
  return {
    entries, load, nextPage: pages.at(-1)?.data.nextPage ?? null, issue: current?.issue,
    loading: Boolean(scope && (!current || current.loading)),
    ready: !scope || Boolean(current?.pages[1] && !current.issue),
  };
}
