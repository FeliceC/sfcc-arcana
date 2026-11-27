import { useState, type FormEvent } from "react";
import { api, type User } from "./api";
import { Seal } from "./Seal";

export function Auth({ needsSetup, onDone }: { needsSetup: boolean; onDone: (u: User) => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = needsSetup
        ? await api.setup({ email, displayName: name, password })
        : await api.login(email, password);
      onDone(r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <form onSubmit={submit}>
        <Seal size={40} />
        <h1>{needsSetup ? "Create the first admin" : "Sign in"}</h1>
        {needsSetup && <p className="muted" style={{ margin: 0 }}>This account gets full access. You can add other people and roles afterwards.</p>}
        <label>Email<input className="input" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {needsSetup && <label>Name<input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></label>}
        <label>Password<input className="input" type="password" required minLength={needsSetup ? 12 : 1}
          autoComplete={needsSetup ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
          {needsSetup && <span className="hint">At least 12 characters.</span>}
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn primary" disabled={busy}>{needsSetup ? "Create admin" : "Sign in"}</button>
      </form>
    </div>
  );
}
