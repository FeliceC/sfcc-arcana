import { XMLParser } from "fast-xml-parser";
import { unzipSync, strFromU8 } from "fflate";

/**
 * Reads an SFCC site export (zip) or a single preferences.xml.
 *
 * Only two things are read: `sites/<id>/preferences.xml` (values) and the SitePreferences type
 * extension in `meta/*.xml` (definitions, which come from the code). Every other file is listed
 * as skipped. `sites/<id>/site.xml` is read only for the site's display name.
 *
 * Checked against a real site export (B2C Commerce 26.10): custom-preferences with all-instances /
 * development / staging / production, set-of-* as repeated <value>, metadata in
 * meta/system-objecttype-extensions.xml. Standard (system) preferences are not managed and are skipped.
 * Note: an export holds every value in clear, including keys stored in plain string attributes.
 */

export type ImportInstance = "development" | "staging" | "production";
const INSTANCES: ImportInstance[] = ["development", "staging", "production"];

export interface ParsedValue { attributeId: string; instanceType: ImportInstance; locale: string; raw: string | string[] }
export interface ParsedSite { sfccSiteId: string; name: string | null; values: ParsedValue[] }
export interface ParsedDefinition {
  attributeId: string; groupId: string; valueType: string; localizable: boolean; enumValues: string[] | null; isSecret: boolean;
}
export interface ParsedUpload { sites: ParsedSite[]; definitions: ParsedDefinition[]; skipped: string[]; warnings: string[] }

const MAX_FILES = 20_000;
const MAX_UNZIPPED = 200 * 1024 * 1024;

const ARRAYS = new Set(["preference", "attribute-definition", "attribute-group", "attribute", "value-definition", "value", "type-extension", "display-name", "name"]);
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  // Files with a DOCTYPE are refused before parsing (see parseXml), so no custom entities exist.
  processEntities: true,
  htmlEntities: false,
  isArray: (name) => ARRAYS.has(name),
});

export class ImportFormatError extends Error {}

function isZip(buf: Uint8Array) {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function parseXml(text: string, file: string): Record<string, unknown> {
  if (/<!DOCTYPE/i.test(text)) throw new ImportFormatError(`${file}: DOCTYPE declarations are not accepted`);
  try { return parser.parse(text) as Record<string, unknown>; }
  catch (e) { throw new ImportFormatError(`${file}: not valid XML (${(e as Error).message})`); }
}

type Node = Record<string, unknown>;
const text = (n: unknown): string => {
  if (n === undefined || n === null) return "";
  if (typeof n === "string") return n;
  if (typeof n === "object" && "#text" in (n as Node)) return String((n as Node)["#text"]);
  return "";
};

/** Values of one `<custom-preferences>` block. `all-instances` applies to every instance type. */
export function parsePreferencesXml(xml: string, file = "preferences.xml"): { values: ParsedValue[]; warnings: string[] } {
  const doc = parseXml(xml, file);
  const root = doc["preferences"] as Node | undefined;
  if (!root) throw new ImportFormatError(`${file}: the root element is not <preferences>`);
  const custom = root["custom-preferences"] as Node | undefined;
  const warnings: string[] = [];
  if (!custom) return { values: [], warnings: [`${file}: no <custom-preferences> block`] };
  const out = new Map<string, ParsedValue>();
  const read = (block: unknown, targets: ImportInstance[]) => {
    for (const p of ((block as Node | undefined)?.["preference"] as Node[] | undefined) ?? []) {
      const attributeId = String(p["@_preference-id"] ?? "");
      if (!attributeId) { warnings.push(`${file}: a <preference> without preference-id was skipped`); continue; }
      const locale = String(p["@_lang"] ?? p["@_xml:lang"] ?? "");
      const vals = p["value"] as unknown[] | undefined;
      const raw: string | string[] = vals ? vals.map(text) : text(p);
      for (const instanceType of targets) out.set(`${attributeId}|${instanceType}|${locale}`, { attributeId, instanceType, locale, raw });
    }
  };
  // all-instances first, so a value written for one instance type wins over it.
  read(custom["all-instances"], INSTANCES);
  for (const inst of INSTANCES) read(custom[inst], [inst]);
  for (const k of Object.keys(custom)) {
    if (k === "sandbox") warnings.push(`${file}: values for <sandbox> were skipped (sandbox is not managed here)`);
    else if (k !== "all-instances" && !INSTANCES.includes(k as ImportInstance) && !k.startsWith("@_")) warnings.push(`${file}: <${k}> was not recognised and was skipped`);
  }
  return { values: [...out.values()], warnings };
}

/** SitePreferences attribute definitions and their groups from a metadata file. */
export function parseMetadataXml(xml: string, file = "meta.xml"): ParsedDefinition[] {
  const doc = parseXml(xml, file);
  const meta = doc["metadata"] as Node | undefined;
  if (!meta) return [];
  const exts = ((meta["type-extension"] as Node[] | undefined) ?? []).filter((t) => t["@_type-id"] === "SitePreferences");
  const defs: ParsedDefinition[] = [];
  for (const ext of exts) {
    const groupOf = new Map<string, string>();
    for (const g of ((ext["group-definitions"] as Node | undefined)?.["attribute-group"] as Node[] | undefined) ?? []) {
      for (const a of (g["attribute"] as Node[] | undefined) ?? []) groupOf.set(String(a["@_attribute-id"]), String(g["@_group-id"]));
    }
    for (const a of ((ext["custom-attribute-definitions"] as Node | undefined)?.["attribute-definition"] as Node[] | undefined) ?? []) {
      const attributeId = String(a["@_attribute-id"] ?? "");
      if (!attributeId) continue;
      const sfType = text(a["type"]) || "string";
      const valueType = sfType.replace(/-/g, "_");
      const vdefs = ((a["value-definitions"] as Node | undefined)?.["value-definition"] as Node[] | undefined) ?? [];
      const enumValues = vdefs.map((v) => text((v["value"] as unknown[] | undefined)?.[0] ?? v["value"])).filter(Boolean);
      defs.push({
        attributeId,
        groupId: groupOf.get(attributeId) ?? "Ungrouped",
        valueType,
        localizable: text(a["localizable-flag"]) === "true",
        enumValues: enumValues.length ? enumValues : null,
        isSecret: sfType === "password",
      });
    }
  }
  return defs;
}

function siteName(xml: string, file: string): string | null {
  try {
    const site = parseXml(xml, file)["site"] as Node | undefined;
    const names = (site?.["name"] as unknown[] | undefined) ?? [];
    return names.length ? text(names[0]) || null : null;
  } catch { return null; }
}

/** `siteHint` names the site when a single preferences.xml is uploaded. */
export function parseUpload(buf: Uint8Array, siteHint?: string): ParsedUpload {
  if (!isZip(buf)) {
    const xml = strFromU8(buf);
    // A metadata file on its own (system-objecttype-extensions.xml): definitions only, no values.
    if (/<metadata[\s>]/.test(xml.slice(0, 4000))) {
      const definitions = parseMetadataXml(xml, "metadata.xml");
      if (!definitions.length) throw new ImportFormatError("This metadata file has no SitePreferences attribute definitions");
      return { sites: [], definitions, skipped: [], warnings: [] };
    }
    if (!siteHint) throw new ImportFormatError("A single preferences.xml needs the site it belongs to");
    const { values, warnings } = parsePreferencesXml(strFromU8(buf), "preferences.xml");
    return { sites: [{ sfccSiteId: siteHint, name: null, values }], definitions: [], skipped: [], warnings };
  }
  let files: Record<string, Uint8Array>;
  let total = 0; let count = 0;
  try {
    files = unzipSync(buf, {
      filter: (f) => {
        count++;
        if (count > MAX_FILES) throw new ImportFormatError("The zip holds too many files");
        // Only the files we read are inflated; the rest are listed as skipped.
        const keep = /(^|\/)sites\/[^/]+\/(preferences|site)\.xml$/.test(f.name) || /(^|\/)meta\/[^/]+\.xml$/.test(f.name);
        if (keep) { total += f.originalSize; if (total > MAX_UNZIPPED) throw new ImportFormatError("The zip is too large once unpacked"); }
        return keep;
      },
    });
  } catch (e) {
    if (e instanceof ImportFormatError) throw e;
    throw new ImportFormatError(`Not a readable zip (${(e as Error).message})`);
  }
  const skipped: string[] = [];
  // fflate's filter sees every entry; list the ones not kept for the report.
  try { unzipSync(buf, { filter: (f) => { if (!(f.name in files) && !f.name.endsWith("/")) skipped.push(f.name); return false; } }); } catch { /* already validated */ }

  const sites = new Map<string, ParsedSite>();
  const definitions = new Map<string, ParsedDefinition>();
  const warnings: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    const s = /(?:^|\/)sites\/([^/]+)\/(preferences|site)\.xml$/.exec(name);
    if (s) {
      const site = sites.get(s[1]!) ?? { sfccSiteId: s[1]!, name: null, values: [] };
      if (s[2] === "preferences") {
        const r = parsePreferencesXml(strFromU8(data), name);
        site.values.push(...r.values); warnings.push(...r.warnings);
      } else site.name = siteName(strFromU8(data), name);
      sites.set(s[1]!, site);
      continue;
    }
    const defs = parseMetadataXml(strFromU8(data), name);
    if (!defs.length) skipped.push(name);
    for (const d of defs) definitions.set(d.attributeId, d);
  }
  if (!sites.size && !definitions.size) {
    throw new ImportFormatError("Nothing to import: the zip has neither sites/<site>/preferences.xml nor SitePreferences definitions in meta/");
  }
  return { sites: [...sites.values()].sort((a, b) => a.sfccSiteId.localeCompare(b.sfccSiteId)), definitions: [...definitions.values()], skipped: skipped.sort(), warnings };
}

/** Turns the text of a value into the shape the editor stores for its type. Returns an error string when it doesn't fit. */
export function coerce(raw: string | string[], valueType: string, enumValues: string[] | null): { value: unknown } | { error: string } {
  const one = Array.isArray(raw) ? raw.join("\n") : raw;
  const many = Array.isArray(raw) ? raw : raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  switch (valueType) {
    case "boolean":
      if (one === "true" || one === "false") return { value: one === "true" };
      return { error: `"${one}" is not true or false` };
    case "int": case "enum_of_int":
      if (/^-?\d+$/.test(one)) return { value: Number(one) };
      return { error: `"${one}" is not a whole number` };
    case "double": case "quantity":
      if (one !== "" && Number.isFinite(Number(one))) return { value: Number(one) };
      return { error: `"${one}" is not a number` };
    case "set_of_string": case "set_of_int": case "set_of_double": case "enum_of_string_multi":
      return { value: many };
    case "enum_of_string":
      if (enumValues && one && !enumValues.includes(one)) return { error: `"${one}" is not one of ${enumValues.join(", ")}` };
      return { value: one };
    default:
      return { value: one };
  }
}
