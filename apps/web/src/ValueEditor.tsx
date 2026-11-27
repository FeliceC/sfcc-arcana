import { useState } from "react";
import type { Definition } from "./api";

/** Picks the right control for each SFCC value type. Returns the parsed value. */
export function ValueEditor({ def, initial, onSave, onCancel }: {
  def: Definition; initial: unknown; onSave: (v: unknown) => void; onCancel: () => void;
}) {
  const t = def.valueType;
  const [text, setText] = useState(() =>
    def.isSecret ? "" : Array.isArray(initial) ? initial.join("\n") : initial === null || initial === undefined ? "" : String(initial));
  const [bool, setBool] = useState(initial === true);
  const [error, setError] = useState<string | null>(null);

  function save() {
    setError(null);
    try {
      if (t === "boolean") return onSave(bool);
      if (t === "int" || t === "enum_of_int") {
        if (!/^-?\d+$/.test(text.trim())) throw new Error("Whole number expected");
        return onSave(Number(text));
      }
      if (t === "double" || t === "money" || t === "quantity") {
        const n = Number(text.replace(",", "."));
        if (text.trim() === "" || Number.isNaN(n)) throw new Error("Number expected");
        return onSave(n);
      }
      if (t.startsWith("set_of_")) {
        const parts = text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
        return onSave(t === "set_of_string" ? parts : parts.map(Number));
      }
      if (def.isSecret && text === "") throw new Error("Enter the new secret value");
      onSave(text);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onCancel();
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !(e.target instanceof HTMLTextAreaElement))) { e.preventDefault(); save(); }
  };

  let control;
  if (t === "boolean") {
    control = (
      <div className="switch" role="group">
        <button type="button" aria-pressed={bool} onClick={() => setBool(true)}>true</button>
        <button type="button" aria-pressed={!bool} onClick={() => setBool(false)}>false</button>
      </div>
    );
  } else if (t.startsWith("enum_of_") && def.enumValues) {
    control = (
      <select className="input mono" autoFocus value={text} onChange={(e) => setText(e.target.value)}>
        <option value="">—</option>
        {def.enumValues.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    );
  } else if (t === "html" || t === "text" || t.startsWith("set_of_")) {
    control = <textarea className="input" autoFocus value={text} onChange={(e) => setText(e.target.value)}
      placeholder={t.startsWith("set_of_") ? "One value per line" : ""} />;
  } else {
    control = <input className="input mono" autoFocus type={def.isSecret ? "password" : "text"}
      autoComplete={def.isSecret ? "new-password" : "off"} value={text} onChange={(e) => setText(e.target.value)}
      placeholder={def.isSecret ? "New secret value" : ""} />;
  }

  return (
    <div className="editor" onKeyDown={keys}>
      {control}
      {def.isSecret && <span className="hint">Stored encrypted. Only people with reveal permission can read it back.</span>}
      {error && <span className="error">{error}</span>}
      <div className="row">
        <button className="btn ghost" type="button" onClick={onCancel}>Cancel</button>
        <button className="btn primary" type="button" onClick={save}>Add to draft</button>
      </div>
    </div>
  );
}
