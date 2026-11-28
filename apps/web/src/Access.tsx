import { useEffect, useMemo, useState, type FormEvent } from "react";
import { PermissionMap } from "./PermissionMap";
import { RolesTree } from "./RolesTree";
import {
  ACTIONS, api, INSTANCES, type AdminUser, type Definition, type InstanceType, type Role, type RoleGrant, type Site, type User,
} from "./api";
import { useI18n } from "./i18n";

/** Shared scope pickers: null means "all". */
export function ScopeSelects({ value, onChange, sites, groups }: {
  value: { siteId: string | null; groupId: string | null; instanceType: InstanceType | null };
  onChange: (v: { siteId: string | null; groupId: string | null; instanceType: InstanceType | null }) => void;
  sites: Site[]; groups: string[];
}) {
  const { t } = useI18n();
  return (
    <>
      <select className="input" aria-label={t("access.colSite")} value={value.siteId ?? ""} onChange={(e) => onChange({ ...value, siteId: e.target.value || null })}>
        <option value="">{t("common.all")}</option>
        {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <select className="input" aria-label={t("access.colGroup")} value={value.groupId ?? ""} onChange={(e) => onChange({ ...value, groupId: e.target.value || null })}>
        <option value="">{t("common.all")}</option>
        {groups.map((g) => <option key={g} value={g}>{g}</option>)}
      </select>
      <select className="input" aria-label={t("access.colEnv")} value={value.instanceType ?? ""} onChange={(e) => onChange({ ...value, instanceType: (e.target.value || null) as InstanceType | null })}>
        <option value="">{t("common.all")}</option>
        {INSTANCES.map((i) => <option key={i} value={i}>{t(`inst.${i}`)}</option>)}
      </select>
    </>
  );
}

export function Access({ me, sites, defs, toast, onChanged }: {
  me: User; sites: Site[]; defs: Definition[]; toast: (m: string) => void; onChanged: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"users" | "roles" | "map">("roles");
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);
  const groups = useMemo(() => [...new Set(defs.map((d) => d.groupId))].sort(), [defs]);

  const load = async () => {
    try {
      const [u, r] = await Promise.all([api.adminUsers(), api.roles()]);
      setUsers(u); setRoles(r);
    } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => { load(); }, []);

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setError(null);
    try { await fn(); await load(); onChanged(); toast(msg); return true; }
    catch (e) { setError((e as Error).message); return false; }
  };

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("access.title")}</h1><p style={{ maxWidth: "70ch" }}>{t("access.intro")}</p></div></div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "roles"} onClick={() => setTab("roles")}>{t("access.roles")}</button>
        <button role="tab" aria-selected={tab === "users"} onClick={() => setTab("users")}>{t("access.users")}</button>
        <button role="tab" aria-selected={tab === "map"} onClick={() => setTab("map")}>{t("access.map")}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {users === null ? <p className="muted">{t("common.loading")}</p> : tab === "users"
        ? <Users me={me} users={users} roles={roles} run={run} />
        : tab === "map" ? <PermissionMap users={users} roles={roles} sites={sites} />
        : <RolesTree roles={roles} users={users} sites={sites} groups={groups} run={run} />}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, msg: string) => Promise<boolean>;

function Users({ me, users, roles, run }: { me: User; users: AdminUser[]; roles: Role[]; run: Run }) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const roleName = new Map(roles.map((r) => [r.id, r.name]));

  return (
    <>
      <div className="actions" style={{ marginTop: 0, marginBottom: 14 }}>
        {!adding && <button className="btn primary" onClick={() => setAdding(true)}>{t("access.addUser")}</button>}
      </div>
      {adding && <UserForm roles={roles} onCancel={() => setAdding(false)}
        onSubmit={async (b) => { if (await run(() => api.createUser(b), t("access.userCreated"))) setAdding(false); }} />}
      <div className="list users">
        <div className="head"><span>{t("access.colName")}</span><span>{t("access.colEmail")}</span><span>{t("access.colRoles")}</span><span>{t("access.colState")}</span><span></span></div>
        {users.map((u) => editing === u.id ? (
          <div key={u.id} className="editing">
            <UserEdit user={u} roles={roles} isMe={u.id === me.id} onCancel={() => setEditing(null)}
              onSave={async (b) => { if (await run(() => api.updateUser(u.id, b), t("access.userSaved"))) setEditing(null); }} />
          </div>
        ) : (
          <div key={u.id}>
            <span style={{ fontWeight: 600 }}>{u.displayName}{u.id === me.id && <span className="muted"> · {t("access.you")}</span>}{u.sso && <span className="chip sso-chip" title={t("access.ssoHint")}>SSO</span>}</span>
            <span className="mono muted">{u.email}</span>
            <span className="chips">{u.roleIds.length ? u.roleIds.map((r) => <span key={r} className="chip">{roleName.get(r)}</span>) : <span className="chip warn-chip">{t("access.noRole")}</span>}</span>
            <span className={`pill ${u.disabled ? "rejected" : "published"}`}>{u.disabled ? t("access.disabled") : t("access.active")}</span>
            <span style={{ justifySelf: "end" }}><button className="btn ghost" onClick={() => setEditing(u.id)}>{t("common.edit")}</button></span>
          </div>
        ))}
      </div>
    </>
  );
}

function RoleChecks({ roles, value, onChange }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="checks">
      {roles.map((r) => (
        <label key={r.id} className="check">
          <input type="checkbox" checked={value.includes(r.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))} />
          <span>{r.name}</span>
        </label>
      ))}
    </div>
  );
}

function UserForm({ roles, onSubmit, onCancel }: {
  roles: Role[]; onCancel: () => void;
  onSubmit: (b: { email: string; displayName: string; password: string; roleIds: string[] }) => void;
}) {
  const { t } = useI18n();
  const [b, setB] = useState({ email: "", displayName: "", password: "", roleIds: [] as string[] });
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(b); };
  return (
    <form className="panel" onSubmit={submit}>
      <div className="grid2">
        <label>{t("access.colName")}<input className="input" required value={b.displayName} onChange={(e) => setB({ ...b, displayName: e.target.value })} /></label>
        <label>{t("access.colEmail")}<input className="input" type="email" required value={b.email} onChange={(e) => setB({ ...b, email: e.target.value })} /></label>
        <label>{t("access.tempPassword")}<input className="input" type="password" autoComplete="new-password" minLength={12} required value={b.password} onChange={(e) => setB({ ...b, password: e.target.value })} />
          <span className="hint">{t("access.tempPasswordHint")}</span></label>
        <div><span className="label">{t("access.colRoles")}</span><RoleChecks roles={roles} value={b.roleIds} onChange={(roleIds) => setB({ ...b, roleIds })} /></div>
      </div>
      <div className="row"><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button><button className="btn primary">{t("access.addUser")}</button></div>
    </form>
  );
}

function UserEdit({ user, roles, isMe, onSave, onCancel }: {
  user: AdminUser; roles: Role[]; isMe: boolean; onCancel: () => void;
  onSave: (b: Partial<{ displayName: string; disabled: boolean; roleIds: string[]; password: string }>) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(user.displayName);
  const [roleIds, setRoleIds] = useState(user.roleIds);
  const [disabled, setDisabled] = useState(user.disabled);
  const [password, setPassword] = useState("");
  return (
    <form className="panel flush" onSubmit={(e) => { e.preventDefault(); onSave({ displayName: name, roleIds, disabled, ...(password ? { password } : {}) }); }}>
      <div className="grid2">
        <label>{t("access.colName")}<input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>{t("access.resetPassword")}<input className="input" type="password" autoComplete="new-password" minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <div><span className="label">{t("access.colRoles")}</span><RoleChecks roles={roles} value={roleIds} onChange={setRoleIds} /></div>
        <div><span className="label">{t("access.colState")}</span>
          <div className="switch" role="group">
            <button type="button" aria-pressed={!disabled} onClick={() => setDisabled(false)}>{t("access.active")}</button>
            <button type="button" aria-pressed={disabled} disabled={isMe} onClick={() => setDisabled(true)}>{t("access.disabled")}</button>
          </div>
        </div>
      </div>
      <div className="row"><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button><button className="btn primary">{t("common.save")}</button></div>
    </form>
  );
}

function Roles({ roles, sites, groups, run }: { roles: Role[]; sites: Site[]; groups: string[]; run: Run }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<string | "new" | null>(null);
  return (
    <>
      <div className="actions" style={{ marginTop: 0, marginBottom: 14 }}>
        {open !== "new" && <button className="btn primary" onClick={() => setOpen("new")}>{t("access.addRole")}</button>}
      </div>
      {open === "new" && <RoleEditor sites={sites} groups={groups} onCancel={() => setOpen(null)}
        onSave={async (b) => { if (await run(() => api.createRole(b), t("access.roleSaved"))) setOpen(null); }} />}
      <div className="cards">
        {roles.map((r) => open === r.id ? (
          <RoleEditor key={r.id} role={r} sites={sites} groups={groups} onCancel={() => setOpen(null)}
            onDelete={async () => { if (confirm(t("access.deleteRoleConfirm", { name: r.name })) && await run(() => api.deleteRole(r.id), t("access.roleDeleted"))) setOpen(null); }}
            onSave={async (b) => { if (await run(() => api.updateRole(r.id, b), t("access.roleSaved"))) setOpen(null); }} />
        ) : (
          <article key={r.id} className="card">
            <header>
              <div><h3>{r.name}</h3>{r.description && <p className="muted">{r.description}</p>}</div>
              <span className="mono muted">{t("access.members", { n: r.memberCount })}</span>
            </header>
            <GrantSummary grants={r.grants} sites={sites} />
            <div className="row"><button className="btn ghost" onClick={() => setOpen(r.id)}>{t("common.edit")}</button></div>
          </article>
        ))}
      </div>
    </>
  );
}

function GrantSummary({ grants, sites }: { grants: RoleGrant[]; sites: Site[] }) {
  const { t } = useI18n();
  const site = new Map(sites.map((s) => [s.id, s.name]));
  if (!grants.length) return <p className="muted">{t("access.noPermissions")}</p>;
  return (
    <ul className="grants">
      {grants.map((g, i) => (
        <li key={i}>
          <strong>{t(`action.${g.action}`)}</strong>
          <span className="scope">
            {g.siteId && <span>{site.get(g.siteId)}</span>}
            {g.groupId && <span>{g.groupId}</span>}
            {g.instanceType && <span>{t(`inst.${g.instanceType}`)}</span>}
            {!g.siteId && !g.groupId && !g.instanceType && <span>{t("access.everywhere")}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function RoleEditor({ role, sites, groups, onSave, onCancel, onDelete }: {
  role?: Role; sites: Site[]; groups: string[]; onCancel: () => void; onDelete?: () => void;
  onSave: (b: { name: string; description?: string; grants: RoleGrant[] }) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [grants, setGrants] = useState<RoleGrant[]>(role?.grants.map(({ action, siteId, groupId, instanceType }) => ({ action, siteId, groupId, instanceType })) ?? []);
  const set = (i: number, g: RoleGrant) => setGrants(grants.map((x, j) => (j === i ? g : x)));
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); onSave({ name, description: description || undefined, grants }); }}>
      <div className="grid2">
        <label>{t("access.roleName")}<input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>{t("access.roleDescription")}<input className="input" value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      </div>
      <span className="label" style={{ marginTop: 6 }}>{t("access.permissions")}</span>
      <div className="grant-grid">
        <span className="h">{t("access.colAction")}</span><span className="h">{t("access.colSite")}</span><span className="h">{t("access.colGroup")}</span><span className="h">{t("access.colEnv")}</span><span />
        {grants.map((g, i) => (
          <div className="grant-row" key={i}>
            <select className="input" aria-label={t("access.colAction")} value={g.action} onChange={(e) => set(i, { ...g, action: e.target.value as RoleGrant["action"] })}>
              {ACTIONS.map((a) => <option key={a} value={a}>{t(`action.${a}`)}</option>)}
            </select>
            <ScopeSelects value={g} sites={sites} groups={groups} onChange={(v) => set(i, { ...g, ...v })} />
            <button type="button" className="btn ghost" aria-label={t("common.delete")} onClick={() => setGrants(grants.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
      </div>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <button type="button" className="btn" onClick={() => setGrants([...grants, { action: "read", siteId: null, groupId: null, instanceType: null }])}>{t("access.addPermission")}</button>
        <span style={{ display: "flex", gap: 6 }}>
          {onDelete && <button type="button" className="btn danger" onClick={onDelete}>{t("common.delete")}</button>}
          <button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button>
          <button className="btn primary">{t("common.save")}</button>
        </span>
      </div>
    </form>
  );
}
