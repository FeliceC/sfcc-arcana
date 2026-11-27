import { BadRequestException, ConflictException, Inject, Injectable, Logger } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { generators, Issuer, type BaseClient } from "openid-client";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { secretBlobs, settings, users } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, encryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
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
const SECRET_AAD = "oidc:client_secret";
export const callbackUrl = (publicUrl: string) => `${publicUrl.replace(/\/+$/, "")}/api/auth/oidc/callback`;

/** What the browser must keep between leaving for the provider and coming back. */
export interface OidcPending { state: string; nonce: string; verifier: string; at: number }

export class OidcLoginError extends Error {
  constructor(readonly code: "no_email" | "email_taken" | "disabled" | "failed", message: string) { super(message); }
}

function httpUrl(value: string, field: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new BadRequestException(`${field} is not a valid URL`); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new BadRequestException(`${field} must start with https://`);
  return value.replace(/\/+$/, "");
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
    let clientSecret: string | undefined;
    if (s.clientSecretId) {
      const [blob] = await this.db.select().from(secretBlobs).where(eq(secretBlobs.id, s.clientSecretId));
      if (blob) clientSecret = decryptSecret(blob as SecretBlob, this.keyring, SECRET_AAD);
    }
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
      if (input.clientSecret) {
        const [blob] = await tx.insert(secretBlobs).values(encryptSecret(input.clientSecret, this.keyring, SECRET_AAD)).returning();
        if (clientSecretId) await tx.delete(secretBlobs).where(eq(secretBlobs.id, clientSecretId));
        clientSecretId = blob!.id;
      }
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

  /** Validates the provider's answer and returns a session for the matching (or new) user. */
  async finish(query: Record<string, string>, pending: OidcPending, ip?: string): Promise<{ token: string; user: SessionUser }> {
    if (Date.now() - pending.at > 10 * 60_000) throw new OidcLoginError("failed", "Sign-in took too long, try again");
    const cfg = await this.requireConfig();
    const client = await this.getClient(cfg);
    let claims: Record<string, unknown>;
    try {
      const tokens = await client.callback(callbackUrl(cfg.publicUrl), client.callbackParams(`/api/auth/oidc/callback?${new URLSearchParams(query)}`), {
        state: pending.state, nonce: pending.nonce, code_verifier: pending.verifier,
      });
      claims = { ...tokens.claims() };
      if (!claims.email && tokens.access_token) {
        try { claims = { ...(await client.userinfo(tokens.access_token)), ...claims }; } catch { /* userinfo is optional */ }
      }
    } catch (e) {
      await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", error: (e as Error).message } });
      throw new OidcLoginError("failed", (e as Error).message);
    }

    const subject = `${cfg.issuer}#${String(claims.sub)}`;
    const email = typeof claims.email === "string" ? claims.email.toLowerCase() : null;
    const verified = claims.email_verified === true || claims.email_verified === "true";
    const providedName = (typeof claims.name === "string" && claims.name) || (typeof claims.preferred_username === "string" && claims.preferred_username) || null;
    const name = providedName || email || "OIDC user";

    let [user] = await this.db.select().from(users).where(eq(users.oidcSubject, subject));
    if (user) user = await this.refreshProfile(user, providedName, email, verified, ip);
    if (!user) {
      if (!email) {
        await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", reason: "no_email", subject } });
        throw new OidcLoginError("no_email", "The provider did not send an email address");
      }
      const [byEmail] = await this.db.select().from(users).where(eq(users.email, email));
      if (byEmail) {
        if (!(cfg.linkByEmail && verified) || byEmail.oidcSubject) {
          await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", reason: "email_taken", email } });
          throw new OidcLoginError("email_taken", "An account with this email already exists and can't be linked automatically");
        }
        [user] = await this.db.update(users).set({ oidcSubject: subject }).where(eq(users.id, byEmail.id)).returning();
        await this.audit.record({ actorId: user!.id, action: "user.oidc_linked", target: user!.id, ip, details: { issuer: cfg.issuer } });
      } else {
        [user] = await this.db.insert(users).values({ email, displayName: name, oidcSubject: subject, passwordHash: null }).returning();
        await this.audit.record({ actorId: user!.id, action: "user.created", target: user!.id, ip, details: { via: "oidc", issuer: cfg.issuer } });
      }
    }
    if (user!.disabled) {
      await this.audit.record({ actorId: user!.id, action: "auth.login_failed", ip, details: { method: "oidc", reason: "disabled" } });
      throw new OidcLoginError("disabled", "This account is disabled");
    }
    return this.auth.startSession(user!.id, ip, "oidc");
  }
}
