import { SaxesParser } from "saxes";
import { megabytesFromEnv } from "../common/env";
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
  displayName: string | null; description: string | null;
}
export interface ParsedUpload { sites: ParsedSite[]; definitions: ParsedDefinition[]; skipped: string[]; notLoaded: NotLoaded[] }

/** Why something in the file is not loaded; the web app translates each one. */
export enum NotLoadedReason {
  StandardPreferences = "standard_preferences",
  SandboxValues = "sandbox_values",
  UnrecognisedBlock = "unrecognised_block",
  PreferenceWithoutId = "preference_without_id",
  OtherObjectTypes = "other_object_types",
  FileNotRead = "file_not_read",
  UnknownPreference = "unknown_preference",
  InvalidValue = "invalid_value",
  NotAllowed = "not_allowed",
  TypeConflict = "type_conflict",
}
/** `count` adds up the items' counts: values for preferences, files for files, types for object types. */
export interface NotLoaded { reason: NotLoadedReason; count: number; items: { name: string; count: number }[] }

export function notLoadedCollector() {
  const byReason = new Map<NotLoadedReason, Map<string, number>>();
  return {
    add(reason: NotLoadedReason, name: string, count = 1) {
      if (count <= 0) return;
      const items = byReason.get(reason) ?? new Map<string, number>();
      items.set(name, (items.get(name) ?? 0) + count);
      byReason.set(reason, items);
    },
    list(): NotLoaded[] {
      return [...byReason.entries()].map(([reason, items]) => ({
        reason,
        count: [...items.values()].reduce((a, b) => a + b, 0),
        items: [...items.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      }));
    },
  };
}

/** Skipped files grouped two folders deep, so a full site export doesn't list thousands of paths. */
function skippedGroup(path: string) {
  const parts = path.split("/");
  return parts.length <= 3 ? path : `${parts.slice(0, 2).join("/")}/`;
}

const MAX_FILES = 20_000;
const MAX_UNZIPPED = megabytesFromEnv("ARCANA_IMPORT_MAX_UNZIPPED_MB", 500);

const ARRAYS = new Set(["preference", "attribute-definition", "attribute-group", "attribute", "value-definition", "value", "type-extension", "display-name", "description", "name"]);
export class ImportFormatError extends Error {}

function isZip(buf: Uint8Array) {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

type Node = Record<string, unknown>;
const localName = (name: string) => name.slice(name.indexOf(":") + 1);

/**
 * Streams the XML into plain objects: attributes as "@_name" (namespace prefixes dropped), trimmed text as "#text"
 * or as the value itself, repeated or ARRAYS elements as arrays. A streaming parser keeps a 50 MB value at ~50 MB of
 * memory, where a DOM parser needed over 1.5 GB.
 */
function parseXml(xml: string, file: string): Record<string, unknown> {
  if (/<!DOCTYPE/i.test(xml)) throw new ImportFormatError(`${file}: DOCTYPE declarations are not accepted`);
  // Null-prototype nodes: an element called "constructor" or "__proto__" stays plain data.
  const root: Node = Object.create(null);
  const open: { node: Node; name: string; text: string[] }[] = [{ node: root, name: "", text: [] }];
  const parser = new SaxesParser();
  parser.on("opentag", (tag) => {
    const node: Node = Object.create(null);
    for (const [name, value] of Object.entries(tag.attributes)) if (name !== "xmlns" && !name.startsWith("xmlns:")) node[`@_${localName(name)}`] = value;
    open.push({ node, name: localName(tag.name), text: [] });
  });
  parser.on("text", (t) => open[open.length - 1]!.text.push(t));
  parser.on("cdata", (t) => open[open.length - 1]!.text.push(t));
  parser.on("closetag", () => {
    const { node, name, text } = open.pop()!;
    const content = text.join("").trim();
    if (content && Object.keys(node).length) node["#text"] = content;
    const value = Object.keys(node).length ? node : content;
    const parent = open[open.length - 1]!.node;
    const existing = parent[name];
    if (existing === undefined) parent[name] = ARRAYS.has(name) ? [value] : value;
    else if (Array.isArray(existing)) existing.push(value);
    else parent[name] = [existing, value];
  });
  try { parser.write(xml).close(); }
  catch (e) { throw new ImportFormatError(`${file}: not valid XML (${(e as Error).message})`); }
  return root;
}

const text = (n: unknown): string => {
  if (n === undefined || n === null) return "";
  if (typeof n === "string") return n;
  if (typeof n === "object" && "#text" in (n as Node)) return String((n as Node)["#text"]);
  return "";
};

/** Values of one `<custom-preferences>` block. `all-instances` applies to every instance type. */
export interface ParsedPreferences {
  values: ParsedValue[];
  standard: number; sandbox: number; withoutId: number; unrecognisedBlocks: string[];
}

const preferenceCount = (block: unknown) => (((block as Node | undefined)?.["preference"] as unknown[] | undefined) ?? []).length;

export function parsePreferencesXml(xml: string, file = "preferences.xml"): ParsedPreferences {
  const doc = parseXml(xml, file);
  const root = doc["preferences"] as Node | undefined;
  if (!root) throw new ImportFormatError(`${file}: the root element is not <preferences>`);
  const custom = root["custom-preferences"] as Node | undefined;
  const standardBlock = root["standard-preferences"] as Node | undefined;
  const standard = standardBlock ? Object.keys(standardBlock).filter((k) => !k.startsWith("@_")).reduce((n, k) => n + preferenceCount(standardBlock[k]), 0) : 0;
  if (!custom) return { values: [], standard, sandbox: 0, withoutId: 0, unrecognisedBlocks: [] };
  let withoutId = 0;
  const unrecognisedBlocks: string[] = [];
  const out = new Map<string, ParsedValue>();
  const read = (block: unknown, targets: ImportInstance[]) => {
    for (const p of ((block as Node | undefined)?.["preference"] as Node[] | undefined) ?? []) {
      const attributeId = String(p["@_preference-id"] ?? "");
      if (!attributeId) { withoutId++; continue; }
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
    if (k !== "sandbox" && k !== "all-instances" && !INSTANCES.includes(k as ImportInstance) && !k.startsWith("@_")) unrecognisedBlocks.push(k);
  }
  return { values: [...out.values()], standard, sandbox: preferenceCount(custom["sandbox"]), withoutId, unrecognisedBlocks };
}

/** SitePreferences attribute definitions and their groups from a metadata file. */
export function parseMetadataXml(xml: string, file = "meta.xml"): { definitions: ParsedDefinition[]; otherTypes: string[] } {
  const doc = parseXml(xml, file);
  const meta = doc["metadata"] as Node | undefined;
  if (!meta) return { definitions: [], otherTypes: [] };
  const all = (meta["type-extension"] as Node[] | undefined) ?? [];
  const exts = all.filter((t) => t["@_type-id"] === "SitePreferences");
  const otherTypes = all.map((t) => String(t["@_type-id"] ?? "")).filter((id) => id && id !== "SitePreferences");
  const defs: ParsedDefinition[] = [];
  for (let extension of exts) {
    let groupOf = attributeGroups(extension);
    for (let attribute of ((extension["custom-attribute-definitions"] as Node | undefined)?.["attribute-definition"] as Node[] | undefined) ?? []) {
      let definition = parseDefinition(attribute, groupOf);
      if (definition) defs.push(definition);
    }
  }
  return { definitions: defs, otherTypes };
}

function attributeGroups(extension: Node): Map<string, string> {
  const groupOf = new Map<string, string>();
  for (let group of ((extension["group-definitions"] as Node | undefined)?.["attribute-group"] as Node[] | undefined) ?? []) {
    for (let attribute of (group["attribute"] as Node[] | undefined) ?? []) groupOf.set(String(attribute["@_attribute-id"]), String(group["@_group-id"]));
  }
  return groupOf;
}

function parseDefinition(attribute: Node, groupOf: Map<string, string>): ParsedDefinition | null {
  const attributeId = String(attribute["@_attribute-id"] ?? "");
  if (!attributeId) return null;
  const sfccType = text(attribute["type"]) || "string";
  const valueType = sfccType.replace(/-/g, "_");
  const valueDefinitions = ((attribute["value-definitions"] as Node | undefined)?.["value-definition"] as Node[] | undefined) ?? [];
  const enumValues = valueDefinitions.map((v) => text((v["value"] as unknown[] | undefined)?.[0] ?? v["value"])).filter(Boolean);
  return {
    attributeId,
    groupId: groupOf.get(attributeId) ?? "Ungrouped",
    valueType,
    localizable: text(attribute["localizable-flag"]) === "true",
    enumValues: enumValues.length ? enumValues : null,
    isSecret: sfccType === "password",
    displayName: defaultLanguageText(attribute["display-name"]),
    description: defaultLanguageText(attribute["description"]),
  };
}

/** The x-default text of a localized element (display-name, description), else its first language; null when absent. */
function defaultLanguageText(nodes: unknown): string | null {
  const list = (nodes as Node[] | undefined) ?? [];
  const pick = list.find((n) => typeof n === "object" && (n?.["@_lang"] ?? n?.["@_xml:lang"]) === "x-default") ?? list[0];
  return text(pick).trim() || null;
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
  if (!isZip(buf)) return parseSingleXml(buf, siteHint);
  const { files, skipped } = unzipReadFiles(buf);

  const sites = new Map<string, ParsedSite>();
  const definitions = new Map<string, ParsedDefinition>();
  const notLoaded = notLoadedCollector();
  for (const [name, data] of Object.entries(files)) {
    const s = /(?:^|\/)sites\/([^/]+)\/(preferences|site)\.xml$/.exec(name);
    if (s) {
      const site = sites.get(s[1]!) ?? { sfccSiteId: s[1]!, name: null, values: [] };
      if (s[2] === "preferences") {
        const r = parsePreferencesXml(strFromU8(data), name);
        site.values.push(...r.values);
        addPreferenceDrops(notLoaded, s[1]!, r);
      } else site.name = siteName(strFromU8(data), name);
      sites.set(s[1]!, site);
      continue;
    }
    const { definitions: defs, otherTypes } = parseMetadataXml(strFromU8(data), name);
    if (!defs.length) skipped.push(name);
    for (const d of defs) definitions.set(d.attributeId, d);
    if (defs.length) for (const t of otherTypes) notLoaded.add(NotLoadedReason.OtherObjectTypes, t);
  }
  for (const f of skipped) notLoaded.add(NotLoadedReason.FileNotRead, skippedGroup(f));
  if (!sites.size && !definitions.size) {
    throw new ImportFormatError("Nothing to import: the zip has neither sites/<site>/preferences.xml nor SitePreferences definitions in meta/");
  }
  return {
    sites: [...sites.values()].sort((a, b) => a.sfccSiteId.localeCompare(b.sfccSiteId)), definitions: [...definitions.values()],
    skipped: skipped.sort(), notLoaded: notLoaded.list(),
  };
}

function parseSingleXml(buffer: Uint8Array, siteHint?: string): ParsedUpload {
  const xml = strFromU8(buffer);
  // A metadata file on its own (system-objecttype-extensions.xml): definitions only, no values.
  if (/<metadata[\s>]/.test(xml.slice(0, 4000))) {
    const { definitions, otherTypes } = parseMetadataXml(xml, "metadata.xml");
    if (!definitions.length) throw new ImportFormatError("This metadata file has no SitePreferences attribute definitions");
    const notLoaded = notLoadedCollector();
    for (let typeId of otherTypes) notLoaded.add(NotLoadedReason.OtherObjectTypes, typeId);
    return { sites: [], definitions, skipped: [], notLoaded: notLoaded.list() };
  }
  if (!siteHint) throw new ImportFormatError("A single preferences.xml needs the site it belongs to");
  const preferences = parsePreferencesXml(strFromU8(buffer), "preferences.xml");
  const notLoaded = notLoadedCollector();
  addPreferenceDrops(notLoaded, siteHint, preferences);
  return { sites: [{ sfccSiteId: siteHint, name: null, values: preferences.values }], definitions: [], skipped: [], notLoaded: notLoaded.list() };
}

function unzipReadFiles(buffer: Uint8Array): { files: Record<string, Uint8Array>; skipped: string[] } {
  let files: Record<string, Uint8Array>;
  let total = 0; let count = 0;
  try {
    files = unzipSync(buffer, {
      filter: (f) => {
        count++;
        if (count > MAX_FILES) throw new ImportFormatError("The zip holds too many files");
        // Only the files we read are inflated; the rest are listed as skipped.
        const keep = /(^|\/)sites\/[^/]+\/(preferences|site)\.xml$/.test(f.name) || /(^|\/)meta\/[^/]+\.xml$/.test(f.name);
        if (keep) { total += f.originalSize; if (total > MAX_UNZIPPED) throw new ImportFormatError("The zip is too large once unpacked"); }
        return keep;
      },
    });
  } catch (error) {
    if (error instanceof ImportFormatError) throw error;
    throw new ImportFormatError(`Not a readable zip (${(error as Error).message})`);
  }
  const skipped: string[] = [];
  // fflate's filter sees every entry; list the ones not kept for the report.
  try { unzipSync(buffer, { filter: (f) => { if (!(f.name in files) && !f.name.endsWith("/")) skipped.push(f.name); return false; } }); } catch { /* already validated */ }
  return { files, skipped };
}

function addPreferenceDrops(notLoaded: ReturnType<typeof notLoadedCollector>, site: string, prefs: ParsedPreferences) {
  notLoaded.add(NotLoadedReason.StandardPreferences, site, prefs.standard);
  notLoaded.add(NotLoadedReason.SandboxValues, site, prefs.sandbox);
  notLoaded.add(NotLoadedReason.PreferenceWithoutId, site, prefs.withoutId);
  for (const b of prefs.unrecognisedBlocks) notLoaded.add(NotLoadedReason.UnrecognisedBlock, `${site}: <${b}>`);
}

type Coerced = { value: unknown } | { error: string };

const LIST_TYPES = new Set(["set_of_string", "set_of_int", "set_of_double", "enum_of_string_multi"]);

function coerceWholeNumber(one: string): Coerced {
  if (/^-?\d+$/.test(one)) return { value: Number(one) };
  return { error: `"${one}" is not a whole number` };
}

function coerceNumber(one: string): Coerced {
  if (one !== "" && Number.isFinite(Number(one))) return { value: Number(one) };
  return { error: `"${one}" is not a number` };
}

const TEXT_COERCERS = new Map<string, (one: string, enumValues: string[] | null) => Coerced>([
  ["boolean", (one) => (one === "true" || one === "false" ? { value: one === "true" } : { error: `"${one}" is not true or false` })],
  ["int", coerceWholeNumber],
  ["enum_of_int", coerceWholeNumber],
  ["double", coerceNumber],
  ["quantity", coerceNumber],
  ["enum_of_string", (one, enumValues) => (enumValues && one && !enumValues.includes(one) ? { error: `"${one}" is not one of ${enumValues.join(", ")}` } : { value: one })],
]);

/** Turns the text of a value into the shape the editor stores for its type. Returns an error string when it doesn't fit. */
export function coerce(raw: string | string[], valueType: string, enumValues: string[] | null): Coerced {
  if (LIST_TYPES.has(valueType)) return { value: Array.isArray(raw) ? raw : raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) };
  const one = Array.isArray(raw) ? raw.join("\n") : raw;
  const coerceText = TEXT_COERCERS.get(valueType);
  return coerceText ? coerceText(one, enumValues) : { value: one };
}
