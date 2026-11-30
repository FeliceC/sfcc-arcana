import { BadRequestException, ConflictException, Inject, Injectable, Logger } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { and, eq, inArray } from "drizzle-orm";
import { generators, Issuer, type BaseClient } from "openid-client";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { roles, settings, userRoles, users } from "../db/schema";
import { countActiveAdmins } from "../admin/admin.service";
import { KEYRING } from "../crypto/tokens";
import type { Keyring } from "../crypto/secrets";
import { readStoredSecret, replaceStoredSecret } from "../crypto/stored-secret";
import { AuditService } from "../audit/audit.service";
import { AuthService, type SessionUser } from "./auth.service";

/**
 * Optional sign-in with an OpenID Connect provider (Entra ID, Okta, Google, Keycloak, Authentik…), next to local accounts.
 *
 * - Configured by an admin in the app (Administration → Single sign-on), applied without a restart. Environment
 *   variables, when set, take over and the page becomes read-only.
 * - Authorization code flow with PKCE, state and nonce.
 * - Roles stay in sfcc-arcana: someone signing in for the first time gets an account with no permissions until an admin
 *   gives them a role.
 * - An existing local account is linked only when the provider says the email is verified.
 * - Local sign-in stays available, so a local admin can always get in (break-glass).
 */
export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  scopes: string;
  label: string;
  /** Public base URL of sfcc-arcana, e.g. https://arcana.example.com. The callback is <base>/api/auth/oidc/callback. */
  publicUrl: string;
  /** Link to an existing local account with the same email only when email_verified is true (default). */
  linkByEmail: boolean;
}

export function oidcConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OidcConfig | null {
  const issuer = env.ARCANA_OIDC_ISSUER?.trim();
  const clientId = env.ARCANA_OIDC_CLIENT_ID?.trim();
  if (!issuer || !clientId) return null;
  const secret = env.ARCANA_OIDC_CLIENT_SECRET_FILE
    ? readFileSync(env.ARCANA_OIDC_CLIENT_SECRET_FILE, "utf8").trim()
    : env.ARCANA_OIDC_CLIENT_SECRET?.trim();
  const publicUrl = (env.ARCANA_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (!publicUrl) throw new Error("ARCANA_OIDC_ISSUER is set but ARCANA_PUBLIC_URL is missing: it is needed for the callback URL");
  return {
    issuer, clientId, clientSecret: secret || undefined,
    scopes: env.ARCANA_OIDC_SCOPES?.trim() || "openid email profile",
    label: env.ARCANA_OIDC_LABEL?.trim() || "SSO",
    publicUrl,
    linkByEmail: env.ARCANA_OIDC_LINK_BY_EMAIL !== "false",
  };
}

/** What an admin edits. The client secret is write-only: it is sent to replace the stored one, never read back. */
export interface OidcSettingsInput {
  enabled: boolean; issuer: string; clientId: string; clientSecret?: string; scopes: string; label: string; publicUrl: string; linkByEmail: boolean;
}
interface StoredOidcSettings extends Omit<OidcSettingsInput, "clientSecret"> { clientSecretId: string | null }

const SETTINGS_KEY = "auth.oidc";
const ROLE_MAPPING_KEY = "auth.oidc.roles";

/** Which provider group gives which role. Kept apart from the provider settings, so it works with environment variables too. */
export interface RoleMapping { claim: string; mappings: { group: string; roleId: string }[] }
const NO_MAPPING: RoleMapping = { claim: "groups", mappings: [] };
const SECRET_AAD = "oidc:client_secret";
export const callbackUrl = (publicUrl: string) => `${publicUrl.replace(/\/+$/, "")}/api/auth/oidc/callback`;

/** What the browser must keep between leaving for the provider and coming back. */
export interface OidcPending { state: string; nonce: string; verifier: string; at: number }

class LastAdminError extends Error {}

export class OidcLoginError extends Error {
  constructor(readonly code: "no_email" | "email_taken" | "disabled" | "failed", message: string) { super(message); }
}

function httpUrl(value: string, field: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new BadRequestException(`${field} is not a valid URL`); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new BadRequestException(`${field} must start with https://`);
  return value.replace(/\/+$/, "");
}

function identityFromClaims(config: OidcConfig, claims: Record<string, unknown>) {
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : null;
  const providedName = (typeof claims.name === "string" && claims.name) || (typeof claims.preferred_username === "string" && claims.preferred_username) || null;
  return {
    subject: `${config.issuer}#${String(claims.sub)}`,
    email,
    verified: claims.email_verified === true || claims.email_verified === "true",
    providedName,
    name: providedName || email || "OIDC user",
  };
}

@Injectable()
export class OidcService {
  private readonly log = new Logger("OIDC");
  private readonly envConfig: OidcConfig | null;
  private config?: Promise<OidcConfig | null>;
  private client?: Promise<BaseClient>;

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    @Inject(KEYRING) private readonly keyring: Keyring,
  ) {
    this.envConfig = oidcConfigFromEnv();
    if (this.envConfig) this.log.log(`OpenID Connect configured by environment variables (${this.envConfig.issuer})`);
  }

  get managedByEnv() { return this.envConfig !== null; }

  /** The configuration in use: environment variables, else what an admin saved, else none. Cached until the next save. */
  private current(): Promise<OidcConfig | null> {
    if (!this.config) {
      this.config = this.envConfig ? Promise.resolve(this.envConfig) : this.loadStored();
      this.config.catch(() => { this.config = undefined; });
    }
    return this.config;
  }

  private async stored(): Promise<StoredOidcSettings | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, SETTINGS_KEY));
    return (row?.value as StoredOidcSettings | undefined) ?? null;
  }

  private async loadStored(): Promise<OidcConfig | null> {
    const s = await this.stored();
    if (!s?.enabled) return null;
    const clientSecret = await readStoredSecret(this.db, this.keyring, SECRET_AAD, s.clientSecretId);
    return { issuer: s.issuer, clientId: s.clientId, clientSecret, scopes: s.scopes, label: s.label, publicUrl: s.publicUrl, linkByEmail: s.linkByEmail };
  }

  /** For the sign-in page: whether to show the button, and its label. */
  async publicInfo(): Promise<{ label: string } | null> {
    const cfg = await this.current();
    return cfg ? { label: cfg.label } : null;
  }

  /** For the admin page. Never includes the client secret, only whether one is stored. */
  async settingsView() {
    if (this.envConfig) {
      const { clientSecret, ...rest } = this.envConfig;
      return { managedByEnv: true, enabled: true, ...rest, hasClientSecret: !!clientSecret, callbackUrl: callbackUrl(rest.publicUrl) };
    }
    const s = await this.stored();
    const view = s ?? { enabled: false, issuer: "", clientId: "", clientSecretId: null, scopes: "openid email profile", label: "SSO", publicUrl: "", linkByEmail: true };
    const { clientSecretId, ...rest } = view;
    return { managedByEnv: false, ...rest, hasClientSecret: !!clientSecretId, callbackUrl: rest.publicUrl ? callbackUrl(rest.publicUrl) : null };
  }

  async saveSettings(actorId: string, input: OidcSettingsInput) {
    if (this.envConfig) throw new ConflictException("Single sign-on is set by environment variables: change them there");
    const previous = await this.stored();
    const issuer = input.issuer.trim() ? httpUrl(input.issuer.trim(), "Issuer") : "";
    const publicUrl = input.publicUrl.trim() ? httpUrl(input.publicUrl.trim(), "Public URL") : "";
    if (input.enabled && (!issuer || !input.clientId.trim() || !publicUrl)) {
      throw new BadRequestException("To turn single sign-on on, fill in the issuer, the client ID and the public URL");
    }
    await this.db.transaction(async (tx) => {
      let clientSecretId = previous?.clientSecretId ?? null;
      if (input.clientSecret) clientSecretId = await replaceStoredSecret(tx as unknown as Database, this.keyring, SECRET_AAD, input.clientSecret, clientSecretId);
      const value: StoredOidcSettings = {
        enabled: input.enabled, issuer, clientId: input.clientId.trim(), clientSecretId,
        scopes: input.scopes.trim() || "openid email profile", label: input.label.trim() || "SSO", publicUrl, linkByEmail: input.linkByEmail,
      };
      await tx.insert(settings).values({ key: SETTINGS_KEY, value, updatedBy: actorId })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
    });
    this.config = undefined;
    this.client = undefined;
    await this.audit.record({
      actorId, action: "auth.oidc_settings_changed",
      details: { enabled: input.enabled, issuer, clientId: input.clientId.trim(), publicUrl, linkByEmail: input.linkByEmail, secretChanged: !!input.clientSecret },
    });
    return this.settingsView();
  }

  async roleMapping(): Promise<RoleMapping> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, ROLE_MAPPING_KEY));
    return (row?.value as RoleMapping | undefined) ?? NO_MAPPING;
  }

  async saveRoleMapping(actorId: string, input: RoleMapping): Promise<RoleMapping> {
    const claim = input.claim.trim() || "groups";
    const mappings = input.mappings
      .map((m) => ({ group: m.group.trim(), roleId: m.roleId }))
      .filter((m, i, all) => m.group && all.findIndex((o) => o.group === m.group && o.roleId === m.roleId) === i);
    const roleIds = [...new Set(mappings.map((m) => m.roleId))];
    const known = roleIds.length ? await this.db.select({ id: roles.id }).from(roles).where(inArray(roles.id, roleIds)) : [];
    if (known.length !== roleIds.length) throw new BadRequestException("A mapping points to a role that does not exist");
    const value: RoleMapping = { claim, mappings };
    await this.db.insert(settings).values({ key: ROLE_MAPPING_KEY, value, updatedBy: actorId })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
    await this.audit.record({ actorId, action: "auth.oidc_role_mapping_changed", details: { claim, mappings: mappings.length } });
    return value;
  }

  /**
   * At every sign-in: gives the mapped roles of the person's groups and takes back the provider roles they no longer have.
   * Roles given by an admin are never touched. Without the groups claim (or with too many groups for the token, as Entra ID
   * does above about 200) nothing changes, so a provider hiccup can't strip everyone's roles.
   */
  private async syncRoles(userId: string, claims: Record<string, unknown>, ip?: string) {
    const { claim, mappings } = await this.roleMapping();
    if (!mappings.length) return;
    const overage = !!(claims._claim_names as Record<string, unknown> | undefined)?.[claim];
    const raw = claims[claim];
    if (overage || raw === undefined) {
      await this.audit.record({ actorId: userId, action: "user.provider_groups_missing", target: userId, ip, details: { claim, reason: overage ? "too_many_groups" : "claim_missing" } });
      return;
    }
    const groups = new Set((Array.isArray(raw) ? raw : [raw]).map(String));
    const wanted = new Set(mappings.filter((m) => groups.has(m.group)).map((m) => m.roleId));
    const held = await this.db.select().from(userRoles).where(eq(userRoles.userId, userId));
    const added = [...wanted].filter((roleId) => !held.some((h) => h.roleId === roleId));
    const removed = held.filter((h) => h.fromProvider && !wanted.has(h.roleId)).map((h) => h.roleId);
    if (!added.length && !removed.length) return;
    try {
      await this.db.transaction(async (tx) => {
        if (removed.length) await tx.delete(userRoles).where(and(eq(userRoles.userId, userId), inArray(userRoles.roleId, removed)));
        if (added.length) await tx.insert(userRoles).values(added.map((roleId) => ({ userId, roleId, fromProvider: true })));
        if (await countActiveAdmins(tx as unknown as Database) === 0) throw new LastAdminError();
      });
    } catch (e) {
      if (!(e instanceof LastAdminError)) throw e;
      await this.audit.record({ actorId: userId, action: "user.provider_roles_kept", target: userId, ip, details: { reason: "last_admin" } });
      return;
    }
    await this.audit.record({ actorId: userId, action: "user.roles_from_provider", target: userId, ip, details: { added, removed } });
  }

  /** Reads the provider's discovery document, so an admin knows the issuer answers before turning sign-in on. */
  async testIssuer(issuerUrl: string) {
    const issuer = httpUrl(issuerUrl.trim(), "Issuer");
    try {
      const found = await Issuer.discover(issuer);
      return { ok: true as const, issuer: found.metadata.issuer, authorizationEndpoint: found.metadata.authorization_endpoint ?? null, tokenEndpoint: found.metadata.token_endpoint ?? null };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  }

  private async requireConfig(): Promise<OidcConfig> {
    const cfg = await this.current();
    if (!cfg) throw new Error("OIDC is not configured");
    return cfg;
  }

  /** Discovery is lazy and retried after a failure, so a provider that is down at boot doesn't break the app. */
  private getClient(cfg: OidcConfig): Promise<BaseClient> {
    if (!this.client) {
      this.client = Issuer.discover(cfg.issuer).then((issuer) => new issuer.Client({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uris: [callbackUrl(cfg.publicUrl)],
        response_types: ["code"],
        token_endpoint_auth_method: cfg.clientSecret ? "client_secret_basic" : "none",
      }));
      this.client.catch(() => { this.client = undefined; });
    }
    return this.client;
  }

  async start(): Promise<{ url: string; pending: OidcPending }> {
    const cfg = await this.requireConfig();
    const client = await this.getClient(cfg);
    const pending: OidcPending = { state: generators.state(), nonce: generators.nonce(), verifier: generators.codeVerifier(), at: Date.now() };
    const url = client.authorizationUrl({
      scope: cfg.scopes,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: generators.codeChallenge(pending.verifier),
      code_challenge_method: "S256",
    });
    return { url, pending };
  }

  /**
   * Keeps a returning person's name and email in step with the provider. The email moves only when the provider says it is
   * verified and no other account uses it, so a change at the provider can never take over someone else's address.
   */
  private async refreshProfile(user: typeof users.$inferSelect, providedName: string | null, email: string | null, verified: boolean, ip?: string) {
    const changes: Partial<typeof users.$inferInsert> = {};
    if (providedName && providedName !== user.displayName) changes.displayName = providedName;
    if (email && email !== user.email) {
      const [owner] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email));
      if (verified && !owner) changes.email = email;
      else await this.audit.record({ actorId: user.id, action: "user.oidc_email_kept", target: user.id, ip, details: { reason: verified ? "email_taken" : "not_verified" } });
    }
    if (!Object.keys(changes).length) return user;
    const [updated] = await this.db.update(users).set(changes).where(eq(users.id, user.id)).returning();
    await this.audit.record({ actorId: user.id, action: "user.updated_from_provider", target: user.id, ip, details: { fields: Object.keys(changes) } });
    return updated!;
  }

  private async exchangeCode(config: OidcConfig, query: Record<string, string>, pending: OidcPending, ip?: string): Promise<Record<string, unknown>> {
    const client = await this.getClient(config);
    try {
      const tokens = await client.callback(callbackUrl(config.publicUrl), client.callbackParams(`/api/auth/oidc/callback?${new URLSearchParams(query)}`), {
        state: pending.state, nonce: pending.nonce, code_verifier: pending.verifier,
      });
      let claims: Record<string, unknown> = { ...tokens.claims() };
      if (!claims.email && tokens.access_token) {
        try { claims = { ...(await client.userinfo(tokens.access_token)), ...claims }; } catch { /* userinfo is optional */ }
      }
      return claims;
    } catch (error) {
      await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", error: (error as Error).message } });
      throw new OidcLoginError("failed", (error as Error).message);
    }
  }

  private async linkOrCreateUser(config: OidcConfig, identity: ReturnType<typeof identityFromClaims>, ip?: string) {
    const { subject, email, verified, name } = identity;
    if (!email) {
      await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", reason: "no_email", subject } });
      throw new OidcLoginError("no_email", "The provider did not send an email address");
    }
    const [byEmail] = await this.db.select().from(users).where(eq(users.email, email));
    if (!byEmail) {
      const [created] = await this.db.insert(users).values({ email, displayName: name, oidcSubject: subject, passwordHash: null }).returning();
      await this.audit.record({ actorId: created!.id, action: "user.created", target: created!.id, ip, details: { via: "oidc", issuer: config.issuer } });
      return created;
    }
    if (!(config.linkByEmail && verified) || byEmail.oidcSubject) {
      await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", reason: "email_taken", email } });
      throw new OidcLoginError("email_taken", "An account with this email already exists and can't be linked automatically");
    }
    const [linked] = await this.db.update(users).set({ oidcSubject: subject }).where(eq(users.id, byEmail.id)).returning();
    await this.audit.record({ actorId: linked!.id, action: "user.oidc_linked", target: linked!.id, ip, details: { issuer: config.issuer } });
    return linked;
  }

  /** Validates the provider's answer and returns a session for the matching (or new) user. */
  async finish(query: Record<string, string>, pending: OidcPending, ip?: string): Promise<{ token: string; user: SessionUser }> {
    if (Date.now() - pending.at > 10 * 60_000) throw new OidcLoginError("failed", "Sign-in took too long, try again");
    const cfg = await this.requireConfig();
    const claims = await this.exchangeCode(cfg, query, pending, ip);
    const identity = identityFromClaims(cfg, claims);

    let [user] = await this.db.select().from(users).where(eq(users.oidcSubject, identity.subject));
    if (user) user = await this.refreshProfile(user, identity.providedName, identity.email, identity.verified, ip);
    if (!user) user = await this.linkOrCreateUser(cfg, identity, ip);
    if (user!.disabled) {
      await this.audit.record({ actorId: user!.id, action: "auth.login_failed", ip, details: { method: "oidc", reason: "disabled" } });
      throw new OidcLoginError("disabled", "This account is disabled");
    }
    await this.syncRoles(user!.id, claims, ip);
    return this.auth.startSession(user!.id, ip, "oidc");
  }
}
