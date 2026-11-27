import { useState } from "react";
import type { Definition } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { jsonProblem, jsonToSave, looksLikeJson, prettyJson } from "./json";

/** Picks the right control for each SFCC value type. Returns the parsed value. */
export function ValueEditor({ def, initial, onSave, onCancel }: {
  def: Definition; initial: unknown; onSave: (v: unknown) => void; onCancel: () => void;
}) {
  const { t: tr } = useI18n();
  const t = def.valueType;
  const original = typeof initial === "string" ? initial : "";
  // Only a value that is valid JSON today is edited as JSON, so a value that merely starts with "{" is never blocked.
  const isJson = !def.isSecret && (t === "string" || t === "text" || t === "html") && looksLikeJson(original);
  const [text, setText] = useState(() =>
    isJson ? prettyJson(original)
      : def.isSecret ? "" : Array.isArray(initial) ? initial.join("\n") : initial === null || initial === undefined ? "" : String(initial));
  const problem = isJson ? jsonProblem(text) : null;
  const problemText = problem && tr("editor.jsonProblem", { line: problem.line, column: problem.column, reason: tr(`json.err.${problem.code}` as MessageKey) });
  const [bool, setBool] = useState(initial === true);
  const [error, setError] = useState<string | null>(null);

  function save() {
    setError(null);
    try {
      if (t === "boolean") return onSave(bool);
      if (t === "int" || t === "enum_of_int") {
        if (!/^-?\d+$/.test(text.trim())) throw new Error(tr("editor.wholeNumber"));
        return onSave(Number(text));
      }
      if (t === "double" || t === "money" || t === "quantity") {
        const n = Number(text.replace(",", "."));
        if (text.trim() === "" || Number.isNaN(n)) throw new Error(tr("editor.number"));
        return onSave(n);
      }
      if (t.startsWith("set_of_")) {
        const parts = text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
        return onSave(t === "set_of_string" ? parts : parts.map(Number));
      }
      if (isJson) {
        if (problemText) throw new Error(problemText);
        return onSave(jsonToSave(text, original));
      }
      if (def.isSecret && text === "") throw new Error(tr("editor.secretRequired"));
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
  if (isJson) {
    control = (
      <>
        <textarea className="input mono json-input" autoFocus spellCheck={false} value={text} onChange={(e) => setText(e.target.value)}
          rows={Math.min(Math.max(text.split("\n").length, 4), 22)} aria-invalid={!!problem} />
        <div className="json-tools">
          <button className="btn ghost" type="button" disabled={!!problem} onClick={() => setText(prettyJson(text))}>{tr("editor.jsonFormat")}</button>
          <span className={problem ? "error" : "hint"}>{problemText ?? tr("editor.jsonHint")}</span>
        </div>
      </>
    );
  } else if (t === "boolean") {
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
      placeholder={t.startsWith("set_of_") ? tr("editor.onePerLine") : ""} />;
  } else {
    control = <input className="input mono" autoFocus type={def.isSecret ? "password" : "text"}
      autoComplete={def.isSecret ? "new-password" : "off"} value={text} onChange={(e) => setText(e.target.value)}
      placeholder={def.isSecret ? tr("editor.newSecret") : ""} />;
  }

  return (
    <div className="editor" onKeyDown={keys}>
      {control}
      {def.isSecret && <span className="hint">{tr("editor.secretHint")}</span>}
      {error && <span className="error">{error}</span>}
      <div className="row">
        <button className="btn ghost" type="button" onClick={onCancel}>{tr("common.cancel")}</button>
        <button className="btn primary" type="button" onClick={save}>{tr("editor.addToDraft")}</button>
      </div>
    </div>
  );
}
