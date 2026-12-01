import { useState } from "react";
import type { Definition } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { jsonProblem, jsonToSave, looksLikeJson, prettyJson } from "./json";

const INTEGER_TYPES = ["int", "enum_of_int"];
const DECIMAL_TYPES = ["double", "money", "quantity"];

function parseTypedValue(valueType: string, text: string, translate: ReturnType<typeof useI18n>["t"]): { value: unknown } | null {
  if (INTEGER_TYPES.includes(valueType)) {
    if (!/^-?\d+$/.test(text.trim())) throw new Error(translate("editor.wholeNumber"));
    return { value: Number(text) };
  }
  if (DECIMAL_TYPES.includes(valueType)) {
    const parsedNumber = Number(text.replace(",", "."));
    if (text.trim() === "" || Number.isNaN(parsedNumber)) throw new Error(translate("editor.number"));
    return { value: parsedNumber };
  }
  if (valueType.startsWith("set_of_")) {
    const parts = text.split(/[\n,]/).map((part) => part.trim()).filter(Boolean);
    return { value: valueType === "set_of_string" ? parts : parts.map(Number) };
  }
  return null;
}

/** Picks the right control for each SFCC value type. Returns the parsed value. */
export function ValueEditor({ def, initial, onSave, onCancel, saveLabel, label }: {
  def: Definition; initial: unknown; onSave: (v: unknown) => void; onCancel: () => void; saveLabel?: string; label?: string;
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
  const [bool, setBool] = useState<boolean | null>(typeof initial === "boolean" ? initial : null);
  const [error, setError] = useState<string | null>(null);

  function save() {
    setError(null);
    try {
      if (t === "boolean") {
        if (bool === null) throw new Error(tr("editor.chooseBoolean"));
        return onSave(bool);
      }
      const typed = parseTypedValue(t, text, tr);
      if (typed) return onSave(typed.value);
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

  return (
    <div className="editor" onKeyDown={keys}>
      <ValueControl def={def} label={label ?? def.attributeId} text={text} setText={setText} bool={bool} setBool={setBool} isJson={isJson} problem={problem} problemText={problemText} />
      {def.isSecret && <span className="hint">{tr("editor.secretHint")}</span>}
      {error && <span className="error">{error}</span>}
      <div className="row">
        <button className="btn ghost" type="button" onClick={onCancel}>{tr("common.cancel")}</button>
        <button className="btn primary" type="button" onClick={save}>{saveLabel ?? tr("editor.addToDraft")}</button>
      </div>
    </div>
  );
}

function ValueControl({ def, label, text, setText, bool, setBool, isJson, problem, problemText }: {
  def: Definition; label: string; text: string; setText: (text: string) => void; bool: boolean | null; setBool: (bool: boolean) => void;
  isJson: boolean; problem: ReturnType<typeof jsonProblem>; problemText: string | null;
}) {
  const { t: tr } = useI18n();
  const t = def.valueType;
  if (isJson) return <JsonControl label={label} text={text} setText={setText} problem={problem} problemText={problemText} />;
  if (t === "boolean") {
    return (
      <div className="switch" role="group" aria-label={label}>
        <button type="button" aria-pressed={bool === true} onClick={() => setBool(true)}>true</button>
        <button type="button" aria-pressed={bool === false} onClick={() => setBool(false)}>false</button>
      </div>
    );
  }
  if (t.startsWith("enum_of_") && def.enumValues) {
    return (
      <select className="input mono" autoFocus aria-label={label} value={text} onChange={(e) => setText(e.target.value)}>
        <option value="">—</option>
        {def.enumValues.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    );
  }
  if (t === "html" || t === "text" || t.startsWith("set_of_")) {
    return <textarea className="input" autoFocus aria-label={label} value={text} onChange={(e) => setText(e.target.value)}
      placeholder={t.startsWith("set_of_") ? tr("editor.onePerLine") : ""} />;
  }
  return <input className="input mono" autoFocus aria-label={label} type={def.isSecret ? "password" : "text"}
    autoComplete={def.isSecret ? "new-password" : "off"} value={text} onChange={(e) => setText(e.target.value)}
    placeholder={def.isSecret ? tr("editor.newSecret") : ""} />;
}

function JsonControl({ label, text, setText, problem, problemText }: {
  label: string; text: string; setText: (text: string) => void; problem: ReturnType<typeof jsonProblem>; problemText: string | null;
}) {
  const { t: tr } = useI18n();
  return (
    <>
      <textarea className="input mono json-input" autoFocus aria-label={label} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)}
        rows={Math.min(Math.max(text.split("\n").length, 4), 22)} aria-invalid={!!problem} />
      <div className="json-tools">
        <button className="btn ghost" type="button" disabled={!!problem} onClick={() => setText(prettyJson(text))}>{tr("editor.jsonFormat")}</button>
        <span className={problem ? "error" : "hint"}>{problemText ?? tr("editor.jsonHint")}</span>
      </div>
    </>
  );
}
