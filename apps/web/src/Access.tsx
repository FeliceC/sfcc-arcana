import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from "react";
import { RolesTree } from "./RolesTree";
import {
  api, type AdminUser, type Definition, type Role, type Site, type User,
} from "./api";
import { useI18n } from "./i18n";

// The graph library is heavy: it loads only when the map tab opens.
const PermissionMap = lazy(() => import("./PermissionMap").then((module) => ({ default: module.PermissionMap })));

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
        : tab === "map" ? <Suspense fallback={<p className="muted">{t("common.loading")}</p>}><PermissionMap users={users} roles={roles} sites={sites} /></Suspense>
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
              onResetTwoFactor={() => { if (window.confirm(t("access.resetTwoFactorConfirm", { name: u.displayName }))) void run(() => api.resetTwoFactor(u.id), t("access.twoFactorReset")); }}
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

function UserEdit({ user, roles, isMe, onSave, onCancel, onResetTwoFactor }: {
  user: AdminUser; roles: Role[]; isMe: boolean; onCancel: () => void; onResetTwoFactor: () => void;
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
      <div className="row">
        {user.twoFactor && <button type="button" className="btn ghost danger-text" onClick={onResetTwoFactor} title={t("access.resetTwoFactorHint")}>{t("access.resetTwoFactor")}</button>}
        <button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button><button className="btn primary">{t("common.save")}</button>
      </div>
    </form>
  );
}