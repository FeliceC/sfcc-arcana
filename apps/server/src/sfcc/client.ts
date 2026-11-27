/**
 * Minimal SFCC OCAPI Data API client for site preferences.
 *
 * TO VERIFY ON A REAL SANDBOX (not yet confirmed against official docs):
 * - token endpoint and Basic-auth client_credentials flow
 * - GET/PATCH path shape for preference groups per instance type
 * - how password-type values are returned (masked or clear; `mask_passwords` param)
 * - whether staging accepts PATCH for instance types other than its own
 * These are isolated here so fixing them touches only this file.
 */

export type InstanceType = "sandbox" | "development" | "staging" | "production";

export interface SfccConfig {
  host: string;
  clientId: string;
  clientSecret: string;
  apiVersion: string; // e.g. v24_5
  tokenUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Values keyed by attribute id without the `c_` prefix. */
export type PreferenceValues = Record<string, unknown>;

const DEFAULT_TOKEN_URL = "https://account.demandware.com/dwsso/oauth2/access_token";

export class SfccClient {
  private token?: { value: string; expiresAt: number };
  private readonly fetch: typeof fetch;

  constructor(private readonly cfg: SfccConfig) {
    this.fetch = cfg.fetchImpl ?? fetch;
  }

  private get baseUrl(): string {
    return `https://${this.cfg.host}/s/-/dw/data/${this.cfg.apiVersion}`;
  }

  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token.value;
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64");
    const res = await this.fetch(this.cfg.tokenUrl ?? DEFAULT_TOKEN_URL, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
    });
    if (!res.ok) throw new SfccError(`Token request failed: ${res.status}`, res.status);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await this.accessToken()}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      // Never include response bodies verbatim in errors: they may echo secret values.
      throw new SfccError(`${method} ${path} failed: ${res.status}`, res.status);
    }
    return (await res.json()) as T;
  }

  /** Cheap authenticated call used by "test connection". */
  async ping(): Promise<{ sites: number }> {
    const r = await this.request<{ total?: number }>("GET", "/sites?count=1");
    return { sites: r.total ?? 0 };
  }

  private groupPath(siteId: string, groupId: string, instance: InstanceType): string {
    return `/sites/${encodeURIComponent(siteId)}/site_preferences/preference_groups/${encodeURIComponent(groupId)}/${instance}`;
  }

  async getPreferences(siteId: string, groupId: string, instance: InstanceType): Promise<PreferenceValues> {
    const doc = await this.request<Record<string, unknown>>("GET", this.groupPath(siteId, groupId, instance));
    return stripCustomPrefix(doc);
  }

  async patchPreferences(
    siteId: string,
    groupId: string,
    instance: InstanceType,
    values: PreferenceValues,
  ): Promise<void> {
    await this.request("PATCH", this.groupPath(siteId, groupId, instance), addCustomPrefix(values));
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
