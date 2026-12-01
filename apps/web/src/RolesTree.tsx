import { useEffect, useMemo, useState } from "react";
import { api, INSTANCES, type Action, type AdminUser, type InstanceType, type Role, type RoleGrant, type Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Avatar, Chip } from "./ui";
import { MODULES, PRESETS, allCells, allows, grantsFromCells, hasCell, scopeKind, scopeOf, toggleCell } from "./permModel";

type Run = (fn: () => Promise<unknown>, msg: string) => Promise<boolean>;
interface Draft { id: string | null; name: string; description: string; grants: RoleGrant[] }

const norm = (g: RoleGrant): RoleGrant => ({ action: g.action, siteId: g.siteId, groupId: g.groupId, instanceType: g.instanceType });
const sameGrants = (a: RoleGrant[], b: RoleGrant[]) => {
  const k = (g: RoleGrant) => `${g.action}|${g.siteId}|${g.groupId}|${g.instanceType}`;
  return JSON.stringify(a.map(k).sort()) === JSON.stringify(b.map(k).sort());
};

function isDraftDirty(draft: Draft | null, role: Role | null): boolean {
  if (!draft) return false;
  return !draft.id || !role || draft.name !== role.name || draft.description !== (role.description ?? "") || !sameGrants(draft.grants, role.grants);
}

export function RolesTree({ roles, users, sites, groups, run }: {
  roles: Role[]; users: AdminUser[]; sites: Site[]; groups: string[]; run: Run;
}) {
  const { t } = useI18n();
  const [selId, setSelId] = useState<string | null>(roles[0]?.id ?? null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selAction, setSelAction] = useState<Action | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const role = roles.find((r) => r.id === selId) ?? null;
  // The draft follows the selected role until it is edited.
  useEffect(() => {
    if (role) setDraft({ id: role.id, name: role.name, description: role.description ?? "", grants: role.grants.map(norm) });
    // The selected role was deleted: move to the first one. (selId null means a new role is being drafted.)
    else if (selId !== null) { setSelId(roles[0]?.id ?? null); if (!roles[0]) setDraft(null); }
    setSelAction(null); setConfirmDelete(false);
  }, [selId, roles, role]);

  const dirty = isDraftDirty(draft, role);
  const grants = draft?.grants ?? [];
  const isAdmin = grants.some((g) => g.action === "admin");

  function setActionGrants(action: Action, next: RoleGrant[]) {
    if (!draft) return;
    setDraft({ ...draft, grants: [...draft.grants.filter((g) => g.action !== action), ...next] });
  }
  function toggleLeaf(action: Action) {
    const on = grants.some((g) => g.action === action);
    setActionGrants(action, on ? [] : grantsFromCells(action, allCells(sites), sites, null));
    setSelAction(on ? null : action);
  }
  function startNew(presetId: string | null) {
    const p = PRESETS.find((x) => x.id === presetId);
    setSelId(null);
    setDraft({ id: null, name: p ? t(`roles.preset.${p.id}` as MessageKey) : "", description: p ? t(`roles.presetTag.${p.id}` as MessageKey) : "", grants: p ? p.grants.map(norm) : [] });
    setPicking(false); setSelAction(null);
  }
  async function save() {
    if (!draft) return;
    const body = { name: draft.name.trim(), description: draft.description.trim() || undefined, grants: draft.grants };
    if (draft.id) await run(() => api.updateRole(draft.id!, body), t("roles.saved"));
    else {
      let id: string | null = null;
      if (await run(async () => { id = (await api.createRole(body)).id; }, t("roles.created")) && id) setSelId(id);
    }
  }
  function discard() {
    if (role) setDraft({ id: role.id, name: role.name, description: role.description ?? "", grants: role.grants.map(norm) });
    else { setDraft(null); setSelId(roles[0]?.id ?? null); }
  }

  const members = useMemo(() => users.filter((u) => draft?.id && u.roleIds.includes(draft.id)), [users, draft?.id]);
  const lit = MODULES.flatMap((m) => m.actions).filter((a) => isAdmin || grants.some((g) => g.action === a)).length;

  return (
    <div className="perm">
      <RoleList roles={roles} selectedId={selId} draft={draft} picking={picking} setPicking={setPicking} onSelect={setSelId} onStartNew={startNew} />

      {!draft ? <div className="perm-main"><p className="win-empty">{t("roles.none")}</p></div> : (
        <>
          <div className="perm-main">
            <div className="win-bar">
              <input className="perm-name" value={draft.name} placeholder={t("roles.namePh")} aria-label={t("roles.name")}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              <input className="perm-desc" value={draft.description} placeholder={t("roles.descPh")} aria-label={t("roles.desc")}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              <span className="spacer" />
              <Chip kind="work">{t("roles.lit", { n: lit, total: 9 })}</Chip>
            </div>
            <div className="tree">
              <div className="tree-root">
                <div className="tree-seal" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.25" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M12 4.5 19.5 12 12 19.5 4.5 12Z" fill="none" stroke="currentColor" strokeWidth="1.5" /><circle cx="12" cy="12" r="2.4" fill="#7d9cf0" /></svg>
                </div>
                <b>{draft.name || t("roles.untitled")}</b>
                <div className="tree-members">
                  {members.slice(0, 5).map((u) => <span key={u.id} title={u.displayName}><Avatar name={u.displayName} /></span>)}
                  {members.length > 5 && <small>+{members.length - 5}</small>}
                  {members.length === 0 && <small>{t("roles.noMembers")}</small>}
                </div>
              </div>
              <div className="tree-stub on" />
              <div className="tree-spine">
                {MODULES.map((m) => {
                  const onCount = m.actions.filter((a) => isAdmin || grants.some((g) => g.action === a)).length;
                  const mOn = onCount > 0;
                  return (
                    <div key={m.id} className="tree-mod">
                      <div className={`tree-stub${mOn ? " on" : ""}`} />
                      <div className={`tree-node${mOn ? " on" : ""}`}>
                        <span className="dot" />
                        <span><b>{t(`mod.${m.id}` as MessageKey)}</b><small>{mOn ? (onCount === m.actions.length ? t("roles.modOn") : t("roles.modPart", { n: onCount, total: m.actions.length })) : t("roles.modOff")}</small></span>
                      </div>
                      <div className={`tree-stub short${mOn ? " on" : ""}`} />
                      <div className={`tree-leaves${mOn ? " on" : ""}`}>
                        {m.actions.map((a) => {
                          const own = grants.some((g) => g.action === a);
                          const on = own || isAdmin;
                          const sc = own ? scopeOf(grants, a, sites) : null;
                          return (
                            <div key={a} className="tree-leaf">
                              <div className={`tree-stub tiny${on ? " on" : ""}`} />
                              <button type="button" className={`leaf${on ? " on" : ""}`} aria-pressed={on}
                                disabled={isAdmin && a !== "admin"} onClick={() => toggleLeaf(a)}>
                                <span className="sw"><i /></span>{t(`leaf.${a}` as MessageKey)}
                              </button>
                              {own && <button type="button" className={`scope${selAction === a ? " is-sel" : ""}`} onClick={() => setSelAction(a)}>
                                {scopeLabel(a, sc, sites, t)}
                              </button>}
                              {!own && isAdmin && a !== "admin" && <span className="scope muted-scope">{t("roles.viaAdmin")}</span>}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <RoleFooter draft={draft} roles={roles} members={members} confirmDelete={confirmDelete} setConfirmDelete={setConfirmDelete}
              dirty={dirty} run={run} onDeleted={setSelId} onDiscard={discard} onSave={save} />
          </div>

          <aside className="perm-side">
            <Summary grants={grants} sites={sites} />
            <ScopePanel action={selAction} grants={grants} sites={sites} groups={groups} onChange={(a, gs) => setActionGrants(a, gs)} />
            <TryAs users={users} roles={roles} draft={draft} sites={sites} groups={groups} />
          </aside>
        </>
      )}
    </div>
  );
}

function RoleList({ roles, selectedId, draft, picking, setPicking, onSelect, onStartNew }: {
  roles: Role[]; selectedId: string | null; draft: Draft | null; picking: boolean; setPicking: (picking: boolean) => void;
  onSelect: (id: string) => void; onStartNew: (presetId: string | null) => void;
}) {
  const { t } = useI18n();
  return (
    <nav className="perm-roles" aria-label={t("access.roles")}>
      <div className="perm-label">{t("roles.list")}</div>
      {roles.map((r) => (
        <button key={r.id} type="button" className={`perm-role${r.id === selectedId && draft?.id ? " is-on" : ""}`} onClick={() => onSelect(r.id)}>
          <span><b>{r.name}</b><small>{r.description || t("roles.noDesc")}</small></span>
          <em>{r.memberCount}</em>
        </button>
      ))}
      {draft && !draft.id && (
        <button type="button" className="perm-role is-on"><span><b>{draft.name || t("roles.untitled")}</b><small>{t("roles.unsaved")}</small></span></button>
      )}
      <button type="button" className="btn perm-new" onClick={() => setPicking(!picking)}>+ {t("roles.new")}</button>
      {picking && (
        <div className="perm-presets">
          <div className="perm-label">{t("roles.startFrom")}</div>
          {PRESETS.map((p) => (
            <button key={p.id} type="button" className="perm-role" onClick={() => onStartNew(p.id)}>
              <span><b>{t(`roles.preset.${p.id}` as MessageKey)}</b><small>{t(`roles.presetTag.${p.id}` as MessageKey)}</small></span>
            </button>
          ))}
          <button type="button" className="perm-role" onClick={() => onStartNew(null)}><span><b>{t("roles.empty")}</b><small>{t("roles.emptyTag")}</small></span></button>
        </div>
      )}
    </nav>
  );
}

function RoleFooter({ draft, roles, members, confirmDelete, setConfirmDelete, dirty, run, onDeleted, onDiscard, onSave }: {
  draft: Draft; roles: Role[]; members: AdminUser[]; confirmDelete: boolean; setConfirmDelete: (confirm: boolean) => void;
  dirty: boolean; run: Run; onDeleted: (nextSelectedId: string | null) => void; onDiscard: () => void; onSave: () => void;
}) {
  const { t, plural } = useI18n();
  return (
    <div className="perm-foot">
      {draft.id && (confirmDelete
        ? <span className="perm-del">{plural("roles.delAsk", members.length)}
            <button className="btn danger-solid" onClick={() => run(() => api.deleteRole(draft.id!), t("roles.deleted")).then((ok) => { if (ok) onDeleted(roles.find((r) => r.id !== draft.id)?.id ?? null); })}>{t("common.delete")}</button>
            <button className="btn ghost" onClick={() => setConfirmDelete(false)}>{t("common.cancel")}</button></span>
        : <button className="btn ghost danger-text" onClick={() => setConfirmDelete(true)}>{t("roles.delete")}</button>)}
      <span className="spacer" />
      {dirty && <span className="hint">{t("roles.unsavedHint")}</span>}
      <button className="btn" disabled={!dirty} onClick={onDiscard}>{t("roles.discard")}</button>
      <button className="btn primary" disabled={!dirty || !draft.name.trim()} onClick={onSave}>{t("common.save")}</button>
    </div>
  );
}

type T = (k: MessageKey, v?: Record<string, string | number>) => string;

function scopeLabel(a: Action, sc: ReturnType<typeof scopeOf>, sites: Site[], t: T): string {
  if (!sc || scopeKind(a) === "global" || sc.everywhere) return t("scope.everywhere");
  const onSites = sites.filter((s) => INSTANCES.some((e) => hasCell(sc, s.id, e)));
  const parts: string[] = [];
  parts.push(onSites.length === sites.length ? t("scope.allSites") : onSites.map((s) => s.name).join(", "));
  if (sc.mixedGroups) parts.push(t("scope.groupsMixed"));
  else if (sc.group) parts.push(sc.group);
  if (scopeKind(a) === "site-env") {
    const envs = INSTANCES.filter((e) => onSites.some((s) => hasCell(sc, s.id, e)));
    const uniform = onSites.every((s) => INSTANCES.every((e) => hasCell(sc, s.id, e) === envs.includes(e)));
    if (!uniform) parts.push(t("scope.variesBySite"));
    else if (envs.length < INSTANCES.length) parts.push(envs.map((e) => t(`inst.${e}` as MessageKey)).join(", "));
    else parts.push(t("scope.allEnvs"));
  }
  if (parts[0] === t("scope.allSites") && parts.length === 1) return t("scope.everywhere");
  return parts.join(" · ");
}

function Summary({ grants, sites }: { grants: RoleGrant[]; sites: Site[] }) {
  const { t } = useI18n();
  const isAdmin = grants.some((g) => g.action === "admin");
  const all = MODULES.flatMap((m) => m.actions);
  const can = all.filter((a) => grants.some((g) => g.action === a));
  const cant = all.filter((a) => !isAdmin && !grants.some((g) => g.action === a) && a !== "read");
  return (
    <section className="perm-box">
      <div className="perm-label">{t("roles.plain")}</div>
      {isAdmin ? <p>{t("roles.plainAdmin")}</p> : can.length === 0 ? <p>{t("roles.plainNone")}</p> : (
        <>
          <p>{t("roles.plainLead")}</p>
          <ul>{can.map((a) => {
            const sc = scopeOf(grants, a, sites);
            const where = scopeLabel(a, sc, sites, t);
            return <li key={a}>{t(`phrase.${a}` as MessageKey)}{where === t("scope.everywhere") ? `, ${t("scope.everywhereLower")}` : `: ${where}`}</li>;
          })}</ul>
        </>
      )}
      {cant.length > 0 && can.length > 0 && <p className="muted small">{t("roles.cant", { list: cant.map((a) => t(`short.${a}` as MessageKey)).join(", ") })}</p>}
    </section>
  );
}

function ScopePanel({ action, grants, sites, groups, onChange }: {
  action: Action | null; grants: RoleGrant[]; sites: Site[]; groups: string[]; onChange: (a: Action, gs: RoleGrant[]) => void;
}) {
  const { t } = useI18n();
  if (!action || !grants.some((g) => g.action === action)) {
    return <section className="perm-box"><div className="perm-label">{t("roles.where")}</div><p className="muted small">{t("roles.whereHint")}</p></section>;
  }
  const kind = scopeKind(action);
  const sc = scopeOf(grants, action, sites)!;
  if (kind === "global") {
    return <section className="perm-box"><div className="perm-label">{t("roles.where")}</div><p><b>{t(`leaf.${action}` as MessageKey)}</b></p><p className="muted small">{t("roles.globalNote")}</p></section>;
  }
  const envs: InstanceType[] = kind === "site" ? [INSTANCES[0]!] : INSTANCES;
  const set = (cells: Set<string>, group = sc.group) => onChange(action, grantsFromCells(action, cells, sites, group));
  return (
    <section className="perm-box">
      <div className="perm-label">{t("roles.where")}</div>
      <p><b>{t(`leaf.${action}` as MessageKey)}</b></p>
      <div className="scope-grid" style={{ gridTemplateColumns: `minmax(0, 1.3fr) repeat(${envs.length}, minmax(0, 1fr))` }}>
        <span />
        {kind === "site" ? <span className="h">{t("roles.visible")}</span> : envs.map((e) => <span key={e} className="h">{t(`inst.${e}` as MessageKey)}</span>)}
        {sites.map((s) => [
          <span key={s.id} className="site">{s.name}</span>,
          ...envs.map((e) => {
            const on = hasCell(sc, s.id, e);
            return <button key={s.id + e} type="button" className={`cell${on ? " on" : ""}`} aria-pressed={on}
              aria-label={`${s.name} ${kind === "site" ? "" : t(`inst.${e}` as MessageKey)}`}
              onClick={() => set(toggleCell(sc.cells, s.id, e, kind))}>{on ? "●" : ""}</button>;
          }),
        ])}
      </div>
      {kind === "site-env" && (
        <label className="label small">{t("roles.group")}
          <select className="input" value={sc.mixedGroups ? "__mixed" : sc.group ?? ""} onChange={(e) => set(sc.cells, e.target.value || null)}>
            <option value="">{t("roles.allGroups")}</option>
            {sc.mixedGroups && <option value="__mixed" disabled>{t("scope.groupsMixed")}</option>}
            {groups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </label>
      )}
      <p className="muted small">{t("roles.allNote")}</p>
    </section>
  );
}

function TryAs({ users, roles, draft, sites, groups }: { users: AdminUser[]; roles: Role[]; draft: Draft; sites: Site[]; groups: string[] }) {
  const { t } = useI18n();
  const [userId, setUserId] = useState(users[0]?.id ?? "");
  const [action, setAction] = useState<Action>("edit");
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [group, setGroup] = useState(groups[0] ?? "");
  const [env, setEnv] = useState<InstanceType>("production");
  const u = users.find((x) => x.id === userId);
  const gs = effectiveGrants(u, draft, roles);
  const ok = u && !u.disabled && grantsAllow(gs, action, { siteId, groupId: group, instanceType: env });
  const scoped = scopeKind(action) === "site-env";
  return (
    <section className="perm-box try">
      <div className="perm-label">{t("roles.tryAs")}</div>
      <div className="try-grid">
        <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)} aria-label={t("roles.tryUser")}>
          {users.map((x) => <option key={x.id} value={x.id}>{x.displayName}</option>)}
        </select>
        <select className="input" value={action} onChange={(e) => setAction(e.target.value as Action)} aria-label={t("roles.tryAction")}>
          {MODULES.flatMap((m) => m.actions).map((a) => <option key={a} value={a}>{t(`leaf.${a}` as MessageKey)}</option>)}
        </select>
        {scopeKind(action) !== "global" && <select className="input" value={siteId} onChange={(e) => setSiteId(e.target.value)} aria-label={t("roles.trySite")}>
          {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>}
        {scoped && <select className="input" value={group} onChange={(e) => setGroup(e.target.value)} aria-label={t("roles.group")}>
          {groups.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>}
        {scoped && <select className="input" value={env} onChange={(e) => setEnv(e.target.value as InstanceType)} aria-label={t("roles.tryEnv")}>
          {INSTANCES.map((e) => <option key={e} value={e}>{t(`inst.${e}` as MessageKey)}</option>)}
        </select>}
      </div>
      <p className={`try-answer ${ok ? "yes" : "no"}`}>
        {tryAnswer(u, !!ok, t)}
      </p>
    </section>
  );
}
// The user's grants, with this role's unsaved edits in place of its saved grants.
function effectiveGrants(user: AdminUser | undefined, draft: Draft, roles: Role[]): RoleGrant[] {
  if (!user) return [];
  return user.roleIds.flatMap((rid) => rid === draft.id ? draft.grants : roles.find((r) => r.id === rid)?.grants ?? []);
}

function grantsAllow(grants: RoleGrant[], action: Action, scope: { siteId: string; groupId: string; instanceType: InstanceType }): boolean {
  if (action !== "read") return allows(grants, action, scope);
  return grants.some((g) => g.action === "admin" || (g.action === "read" && (!g.siteId || g.siteId === scope.siteId)));
}

function tryAnswer(user: AdminUser | undefined, allowed: boolean, t: T): string {
  if (!user) return "";
  if (user.disabled) return t("roles.tryDisabled", { name: user.displayName });
  return allowed ? t("roles.tryYes", { name: user.displayName }) : t("roles.tryNo", { name: user.displayName });
}
