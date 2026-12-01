import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { DiffValue } from "./DiffValue";
import { formatValue, INSTANCES, type ChangesetItem, type Definition, type InstanceType, type Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";

type Kind = "all" | "changed" | "new" | "same";
/** The value a change is compared with: the current one, or the one a published changeset replaced. */
export type BeforeValue = { value: unknown };
export const beforeKey = (siteId: string, v: { definitionId: string; instanceType: string; locale: string }) => `${siteId}|${v.definitionId}|${v.instanceType}|${v.locale}`;
const PAGE = 50;

interface Row {
  item: ChangesetItem; def?: Definition; site?: Site;
  before: string; after: string; kind: Exclude<Kind, "all">;
}

/**
 * The changes of a changeset, built for hundreds of rows: grouped by site and preference group, filterable,
 * searchable, a dense before → after table, and "viewed" marks (kept in this browser) to track progress.
 */
export function ReviewList({ csId, contentHash, items, before: beforeValues, beforeLabel, defs, sites, canEdit, onRemove, rowFooter }: {
  csId: string; contentHash: string | null; items: ChangesetItem[]; before: Map<string, BeforeValue>; beforeLabel: string;
  defs: Definition[]; sites: Site[]; canEdit: boolean; onRemove: (ids: string[]) => Promise<void>;
  /** Shown under a row, outside it, so its controls don't open or close the row. */
  rowFooter?: (item: ChangesetItem, definition?: Definition) => ReactNode;
}) {
  const { t, plural } = useI18n();
  const defById = useMemo(() => new Map(defs.map((d) => [d.id, d])), [defs]);
  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);

  const rows: Row[] = useMemo(() => items.map((i) => {
    const cur = beforeValues.get(beforeKey(i.siteId, i));
    const def = defById.get(i.definitionId);
    // A secret being cleared has no encrypted value, so the item alone doesn't say it is a secret: the definition does.
    const secret = i.secret || !!def?.isSecret;
    const before = secret ? (cur ? "••••••••" : "") : formatValue(cur?.value);
    const after = secret ? (i.secret ? t("cs.newSecretEnc") : "") : formatValue(i.valuePlain);
    const same = !secret && cur !== undefined && JSON.stringify(cur.value ?? null) === JSON.stringify(i.valuePlain ?? null);
    return { item: i, def, site: siteById.get(i.siteId), before, after, kind: same ? "same" : cur === undefined ? "new" : "changed" };
  }), [items, beforeValues, defById, siteById, t]);

  // "Viewed" marks live in this browser, per changeset contents: an edit resets them.
  const storeKey = `arcana.viewed.${csId}.${contentHash ?? "draft"}`;
  const [viewed, setViewed] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(storeKey) ?? "[]")); } catch { return new Set(); } });
  useEffect(() => { try { setViewed(new Set(JSON.parse(localStorage.getItem(storeKey) ?? "[]"))); } catch { setViewed(new Set()); } }, [storeKey]);
  const toggleViewed = (ids: string[], on: boolean) => {
    const n = new Set(viewed);
    for (const id of ids) { if (on) n.add(id); else n.delete(id); }
    setViewed(n);
    try { localStorage.setItem(storeKey, JSON.stringify([...n])); } catch { /* private mode: marks last for the page */ }
  };

  const [q, setQ] = useState("");
  const [site, setSite] = useState("");
  const [env, setEnv] = useState<"" | InstanceType>("");
  const [kind, setKind] = useState<Kind>("all");
  const [hideViewed, setHideViewed] = useState(false);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const ql = q.trim().toLowerCase();
  const filtered = rows.filter((r) => (!site || r.item.siteId === site) && (!env || r.item.instanceType === env)
    && (kind === "all" || r.kind === kind) && (!hideViewed || !viewed.has(r.item.id))
    && (!ql || `${r.def?.attributeId} ${r.def?.groupId} ${r.before} ${r.after}`.toLowerCase().includes(ql)));

  const groups = useMemo(() => {
    const m = new Map<string, { key: string; site?: Site; group: string; rows: Row[] }>();
    for (const r of filtered) {
      const key = `${r.item.siteId}|${r.def?.groupId ?? "?"}`;
      const g = m.get(key) ?? { key, site: r.site, group: r.def?.groupId ?? "?", rows: [] };
      g.rows.push(r); m.set(key, g);
    }
    return [...m.values()].sort((a, b) => `${a.site?.name}${a.group}`.localeCompare(`${b.site?.name}${b.group}`));
  }, [filtered]);

  const count = (k: Exclude<Kind, "all">) => rows.filter((r) => r.kind === k).length;
  const siteIds = [...new Set(rows.map((r) => r.item.siteId))];
  const sameIds = rows.filter((r) => r.kind === "same").map((r) => r.item.id);
  const doneN = rows.filter((r) => viewed.has(r.item.id)).length;
  const pct = rows.length ? Math.round((doneN / rows.length) * 100) : 0;

  return (
    <div className="rl">
      <div className="rl-bar">
        <input className="input" type="search" placeholder={t("rl.search")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("rl.search")} />
        {siteIds.length > 1 && (
          <select className="input" value={site} onChange={(e) => setSite(e.target.value)} aria-label={t("rl.site")}>
            <option value="">{t("rl.allSites", { n: siteIds.length })}</option>
            {siteIds.map((id) => <option key={id} value={id}>{siteById.get(id)?.name ?? id}</option>)}
          </select>
        )}
        <select className="input" value={env} onChange={(e) => setEnv(e.target.value as InstanceType | "")} aria-label={t("rl.env")}>
          <option value="">{t("rl.allEnvs")}</option>
          {INSTANCES.map((e) => <option key={e} value={e}>{t(`inst.${e}` as MessageKey)}</option>)}
        </select>
        <div className="seg" role="group" aria-label={t("rl.kind")}>
          {(["all", "changed", "new", "same"] as Kind[]).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {t(`rl.k.${k}` as MessageKey)} <span>{k === "all" ? rows.length : count(k)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="rl-progress">
        <div className="rl-meter" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
        <span>{t("rl.viewed", { n: doneN, total: rows.length })}</span>
        <label className="rl-check"><input type="checkbox" checked={hideViewed} onChange={(e) => setHideViewed(e.target.checked)} />{t("rl.hideViewed")}</label>
        <span className="spacer" />
        {canEdit && sameIds.length > 0 && (
          <button className="btn" onClick={() => onRemove(sameIds)}>{plural("rl.removeSame", sameIds.length)}</button>
        )}
      </div>

      {groups.length === 0 && <p className="win-empty">{rows.length ? t("rl.noMatch") : t("cs.empty")}</p>}

      {groups.map((g) => {
        const isClosed = closed.has(g.key);
        const limit = shown[g.key] ?? PAGE;
        const gViewed = g.rows.filter((r) => viewed.has(r.item.id)).length;
        return (
          <section className="rl-group" key={g.key}>
            <header>
              <button type="button" className="rl-toggle" aria-expanded={!isClosed}
                onClick={() => { const n = new Set(closed); if (isClosed) n.delete(g.key); else n.add(g.key); setClosed(n); }}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.25 3.5 3.5 3.5-3.5" /></svg>
                <b>{g.group}</b><span className="muted">{g.site?.name}</span>
              </button>
              <span className="muted">{t("rl.groupCount", { n: g.rows.length, v: gViewed })}</span>
              <button type="button" className="btn ghost small" onClick={() => toggleViewed(g.rows.map((r) => r.item.id), gViewed < g.rows.length)}>
                {gViewed < g.rows.length ? t("rl.markGroup") : t("rl.unmarkGroup")}
              </button>
            </header>
            {!isClosed && (
              <div className="rl-table" role="table">
                <div className="rl-row head" role="row">
                  <span role="columnheader" aria-label={t("rl.viewedCol")} />
                  <span role="columnheader">{t("prefs.preference")}</span>
                  <span role="columnheader">{t("rl.env")}</span>
                  <span role="columnheader">{beforeLabel}</span>
                  <span role="columnheader">{t("rl.after")}</span>
                </div>
                {g.rows.slice(0, limit).map((r) => {
                  const id = r.item.id; const open = expanded.has(id); const v = viewed.has(id);
                  return (
                    <Fragment key={id}>
                    <div className={`rl-row${v ? " is-viewed" : ""}${open ? " is-open" : ""}`} role="row"
                      onClick={(e) => { if ((e.target as HTMLElement).closest("input")) return; const n = new Set(expanded); if (open) n.delete(id); else n.add(id); setExpanded(n); }}>
                      <span role="cell"><input type="checkbox" checked={v} onChange={(e) => toggleViewed([id], e.target.checked)} aria-label={t("rl.markOne", { name: r.def?.attributeId ?? "" })} /></span>
                      <span role="cell" className="rl-name">
                        <b>{r.def?.attributeId}</b>
                        {r.item.locale && r.item.locale !== "default" && <small className="muted"> · {r.item.locale}</small>}
                        {r.kind === "same" && <em className="rl-tag same">{t("rl.tagSame")}</em>}
                        {r.kind === "new" && <em className="rl-tag new">{t("rl.tagNew")}</em>}
                      </span>
                      <span role="cell"><span className="inst" data-inst={r.item.instanceType}>{t(`inst.${r.item.instanceType}` as MessageKey)}</span></span>
                      <span role="cell" className="rl-val before">{r.before ? <DiffValue value={r.before} other={r.after} side="before" /> : <i className="muted">{t("common.notSet")}</i>}</span>
                      <span role="cell" className="rl-val after">{r.after ? <DiffValue value={r.after} other={r.before} side="after" /> : <i className="muted">{t("common.empty")}</i>}</span>
                    </div>
                    {rowFooter?.(r.item, r.def)}
                    </Fragment>
                  );
                })}
                {g.rows.length > limit && (
                  <button className="rev-more" onClick={() => setShown({ ...shown, [g.key]: limit + PAGE * 4 })}>{t("imp.showAll", { n: g.rows.length - limit })}</button>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
