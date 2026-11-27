/**
 * Compares the values the app considers current with what SFCC reports.
 * Pure function: differences are reported, never auto-resolved.
 */

export type DriftKind =
  | "changed"           // both sides have a value and they differ
  | "missing_in_sfcc"   // app has a value, SFCC does not
  | "only_in_sfcc"      // SFCC has a value the app does not know about
  | "secret_unverifiable"; // secret masked by SFCC: content cannot be compared

export interface DriftItem {
  key: string;
  kind: DriftKind;
  app?: unknown;   // secrets are never included
  sfcc?: unknown;  // secrets are never included
}

export interface CompareOptions {
  /** Keys whose values are secrets: they are never copied into the report. */
  secretKeys?: ReadonlySet<string>;
  /** Value SFCC returns in place of a masked password, if any. */
  isMasked?: (v: unknown) => boolean;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === "";

export function compareValues(
  app: Record<string, unknown>,
  sfcc: Record<string, unknown>,
  opts: CompareOptions = {},
): DriftItem[] {
  const secrets = opts.secretKeys ?? new Set<string>();
  const items: DriftItem[] = [];
  const keys = [...new Set([...Object.keys(app), ...Object.keys(sfcc)])].sort();

  for (const key of keys) {
    const a = app[key];
    const s = sfcc[key];
    const secret = secrets.has(key);
    const redact = (item: DriftItem): DriftItem =>
      secret ? { key: item.key, kind: item.kind } : item;

    if (isEmpty(a) && isEmpty(s)) continue;
    if (secret && !isEmpty(s) && opts.isMasked?.(s)) {
      if (isEmpty(a)) items.push({ key, kind: "only_in_sfcc" });
      else items.push({ key, kind: "secret_unverifiable" });
      continue;
    }
    if (isEmpty(s)) { items.push(redact({ key, kind: "missing_in_sfcc", app: a })); continue; }
    if (isEmpty(a)) { items.push(redact({ key, kind: "only_in_sfcc", sfcc: s })); continue; }
    if (!deepEqual(a, s)) items.push(redact({ key, kind: "changed", app: a, sfcc: s }));
  }
  return items;
}

/** Order-insensitive for set-of-* values, order-sensitive otherwise. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const norm = (x: unknown[]) => x.map((v) => JSON.stringify(v)).sort();
    const na = norm(a), nb = norm(b);
    return na.every((v, i) => v === nb[i]);
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as object).sort(), kb = Object.keys(b as object).sort();
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
    return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}
