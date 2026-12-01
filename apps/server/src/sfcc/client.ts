/**
 * Client for the B2C Commerce API (SCAPI) Preferences, an Admin API.
 *
 * Checked against the official documentation (developer.salesforce.com, Commerce API → Preferences, and the
 * Authorization for SCAPI Admin APIs guide) and the commerce-sdk 6.7.0 sources:
 * - token: POST https://account.demandware.com/dwsso/oauth2/access_token, Basic client_id:secret,
 *   grant_type=client_credentials, scope="SALESFORCE_COMMERCE_API:{realm}_{instance} sfcc.preferences[.rw]".
 *   A token is valid for one instance only.
 * - read: GET  https://{shortCode}.api.commercecloud.salesforce.com/configuration/preferences/v1/organizations/{organizationId}
 *   /site-preference-groups/{groupId}/{instanceType}?siteId=…&maskPasswords=…   (scope sfcc.preferences)
 * - write: PATCH on the same path, body with c_-prefixed attributes                 (scope sfcc.preferences.rw)
 * Not yet run against a real instance.
 */

export type InstanceType = "sandbox" | "development" | "staging" | "production";

export interface SfccConfig {
  /** Eight characters, one per realm; from Business Manager → Salesforce Commerce API Settings. */
  shortCode: string;
  /** f_ecom_{realm}_{instance}, e.g. f_ecom_zzte_053; shown in Business Manager. */
  organizationId: string;
  clientId: string;
  clientSecret: string;
  /** Asks for sfcc.preferences.rw instead of the read-only scope; the API client must allow it. */
  write: boolean;
  tokenUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Values keyed by attribute id without the `c_` prefix. */
export type PreferenceValues = Record<string, unknown>;

export const SHORT_CODE_RE = /^[a-z0-9]{8}$/i;
export const ORGANIZATION_ID_RE = /^f_ecom_[a-z]{4}_(prd|stg|dev|s[0-9]{2}|[0-9]{3})$/;
const DEFAULT_TOKEN_URL = "https://account.demandware.com/dwsso/oauth2/access_token";
// Sends run inside the scheduler loop and the release webhook request: a hung SFCC must not hold them forever.
export const SFCC_REQUEST_TIMEOUT_MS = 30_000;

/** The instance type an organization ID stands for: prd, stg, dev, or a sandbox (sXX or a number). */
export function instanceTypeOf(organizationId: string): InstanceType {
  const instance = organizationId.split("_").pop();
  return instance === "prd" ? "production" : instance === "stg" ? "staging" : instance === "dev" ? "development" : "sandbox";
}

/** A password value as SFCC returns it with maskPasswords: asterisks only. */
export const isMaskedPassword = (value: unknown) => typeof value === "string" && /^\*+$/.test(value);

export class SfccClient {
  private token?: { value: string; expiresAt: number };
  private readonly fetch: typeof fetch;

  constructor(private readonly cfg: SfccConfig) {
    this.fetch = cfg.fetchImpl ?? fetch;
  }

  private get baseUrl(): string {
    return `https://${this.cfg.shortCode}.api.commercecloud.salesforce.com/configuration/preferences/v1/organizations/${this.cfg.organizationId}`;
  }

  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token.value;
    const tenant = this.cfg.organizationId.replace(/^f_ecom_/, "");
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64");
    const res = await this.fetch(this.cfg.tokenUrl ?? DEFAULT_TOKEN_URL, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(SFCC_REQUEST_TIMEOUT_MS),
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: `SALESFORCE_COMMERCE_API:${tenant} ${this.cfg.write ? "sfcc.preferences.rw" : "sfcc.preferences"}`,
      }).toString(),
    });
    if (!res.ok) throw new SfccError(`Token request failed: ${res.status}`, res.status);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async request<T>(method: string, path: string, query: Record<string, string>, body?: unknown): Promise<T> {
    const res = await this.fetch(`${this.baseUrl}${path}?${new URLSearchParams(query)}`, {
      method,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(SFCC_REQUEST_TIMEOUT_MS),
    });
    // Never include response bodies in errors: they may echo secret values.
    if (!res.ok) throw new SfccError(`${method} ${path} failed: ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  /** Cheap authenticated read used by "test connection". */
  async ping(siteId: string): Promise<{ customPreferences: number }> {
    const r = await this.request<{ total?: number }>("GET", "/site-custom-preferences", { siteId, limit: "1" });
    return { customPreferences: r.total ?? 0 };
  }

  private groupPath(groupId: string, instance: InstanceType): string {
    return `/site-preference-groups/${encodeURIComponent(groupId)}/${instance}`;
  }

  /** Password values come back masked: they are compared by presence only, never read in clear. */
  async getPreferences(siteId: string, groupId: string, instance: InstanceType): Promise<PreferenceValues> {
    const doc = await this.request<Record<string, unknown>>("GET", this.groupPath(groupId, instance), { siteId, maskPasswords: "true" });
    return stripCustomPrefix(doc);
  }

  async patchPreferences(siteId: string, groupId: string, instance: InstanceType, values: PreferenceValues): Promise<void> {
    await this.request("PATCH", this.groupPath(groupId, instance), { siteId }, addCustomPrefix(values));
  }
}

export class SfccError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function stripCustomPrefix(doc: Record<string, unknown>): PreferenceValues {
  const out: PreferenceValues = {};
  for (const [k, v] of Object.entries(doc)) if (k.startsWith("c_")) out[k.slice(2)] = v;
  return out;
}

export function addCustomPrefix(values: PreferenceValues): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [`c_${k}`, v]));
}
