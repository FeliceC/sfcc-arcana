/**
 * Builds a site import `preferences.xml` for SFCC.
 *
 * TO VERIFY against a real site export from your instance before relying on it:
 * - namespace and element names (custom-preferences / per instance type)
 * - how set-of-* and localized values are written
 * The builder is a pure function so the format can be fixed in one place.
 */

export const PREFERENCES_NS = "http://www.demandware.com/xml/impex/preferences/2007-03-31";
export type XmlInstance = "development" | "staging" | "production" | "sandbox";

export interface XmlValue {
  attributeId: string;
  instanceType: XmlInstance;
  locale: string; // "" when not localized
  valueType: string;
  value: unknown;
}

export function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!)
    // Strip characters not allowed in XML 1.0.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

function serialize(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map((x) => String(x)).join("\n");
  return String(v);
}

const ORDER: XmlInstance[] = ["development", "staging", "production", "sandbox"];

export function buildPreferencesXml(values: XmlValue[]): string {
  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<preferences xmlns="${PREFERENCES_NS}">`,
    `    <custom-preferences>`,
  ];
  for (const inst of ORDER) {
    const rows = values.filter((v) => v.instanceType === inst)
      .sort((a, b) => a.attributeId.localeCompare(b.attributeId) || a.locale.localeCompare(b.locale));
    if (!rows.length) continue;
    lines.push(`        <${inst}>`);
    for (const r of rows) {
      const lang = r.locale ? ` xml:lang="${escapeXml(r.locale)}"` : "";
      lines.push(`            <preference preference-id="${escapeXml(r.attributeId)}"${lang}>${escapeXml(serialize(r.value))}</preference>`);
    }
    lines.push(`        </${inst}>`);
  }
  lines.push(`    </custom-preferences>`, `</preferences>`, ``);
  return lines.join("\n");
}
