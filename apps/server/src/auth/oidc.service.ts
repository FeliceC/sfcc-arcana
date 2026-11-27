import { Inject, Injectable, Logger } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { generators, Issuer, type BaseClient } from "openid-client";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { users } from "../db/schema";
import { AuditService } from "../audit/audit.service";
import { AuthService, type SessionUser } from "./auth.service";

/**
 * Optional sign-in with an OpenID Connect provider (Entra ID, Okta, Google, Keycloak, Authentik…), next to local accounts.
 *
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

/** What the browser must keep between leaving for the provider and coming back. */
export interface OidcPending { state: string; nonce: string; verifier: string; at: number }

export class OidcLoginError extends Error {
  constructor(readonly code: "no_email" | "email_taken" | "disabled" | "failed", message: string) { super(message); }
}

@Injectable()
export class OidcService {
  private readonly log = new Logger("OIDC");
  private readonly cfg: OidcConfig | null;
  private client?: Promise<BaseClient>;

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {
    this.cfg = oidcConfigFromEnv();
    if (this.cfg) this.log.log(`OpenID Connect enabled (${this.cfg.issuer})`);
  }

  get enabled() { return this.cfg !== null; }
  get label() { return this.cfg?.label ?? null; }
  get redirectUri() { return `${this.cfg!.publicUrl}/api/auth/oidc/callback`; }

  /** Discovery is lazy and retried after a failure, so a provider that is down at boot doesn't break the app. */
  private getClient(): Promise<BaseClient> {
    if (!this.cfg) throw new Error("OIDC is not configured");
    if (!this.client) {
      const cfg = this.cfg;
      this.client = Issuer.discover(cfg.issuer).then((issuer) => new issuer.Client({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uris: [this.redirectUri],
        response_types: ["code"],
        token_endpoint_auth_method: cfg.clientSecret ? "client_secret_basic" : "none",
      }));
      this.client.catch(() => { this.client = undefined; });
    }
    return this.client;
  }

  async start(): Promise<{ url: string; pending: OidcPending }> {
    const client = await this.getClient();
    const pending: OidcPending = { state: generators.state(), nonce: generators.nonce(), verifier: generators.codeVerifier(), at: Date.now() };
    const url = client.authorizationUrl({
      scope: this.cfg!.scopes,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: generators.codeChallenge(pending.verifier),
      code_challenge_method: "S256",
    });
    return { url, pending };
  }

  /** Validates the provider's answer and returns a session for the matching (or new) user. */
  async finish(query: Record<string, string>, pending: OidcPending, ip?: string): Promise<{ token: string; user: SessionUser }> {
    if (Date.now() - pending.at > 10 * 60_000) throw new OidcLoginError("failed", "Sign-in took too long, try again");
    const client = await this.getClient();
    let claims: Record<string, unknown>;
    try {
      const tokens = await client.callback(this.redirectUri, client.callbackParams(`/api/auth/oidc/callback?${new URLSearchParams(query)}`), {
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

    const subject = `${this.cfg!.issuer}#${String(claims.sub)}`;
    const email = typeof claims.email === "string" ? claims.email.toLowerCase() : null;
    const verified = claims.email_verified === true || claims.email_verified === "true";
    const name = (typeof claims.name === "string" && claims.name) || (typeof claims.preferred_username === "string" && claims.preferred_username) || email || "OIDC user";

    let [user] = await this.db.select().from(users).where(eq(users.oidcSubject, subject));
    if (!user) {
      if (!email) {
        await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", reason: "no_email", subject } });
        throw new OidcLoginError("no_email", "The provider did not send an email address");
      }
      const [byEmail] = await this.db.select().from(users).where(eq(users.email, email));
      if (byEmail) {
        if (!(this.cfg!.linkByEmail && verified) || byEmail.oidcSubject) {
          await this.audit.record({ action: "auth.login_failed", ip, details: { method: "oidc", reason: "email_taken", email } });
          throw new OidcLoginError("email_taken", "An account with this email already exists and can't be linked automatically");
        }
        [user] = await this.db.update(users).set({ oidcSubject: subject }).where(eq(users.id, byEmail.id)).returning();
        await this.audit.record({ actorId: user!.id, action: "user.oidc_linked", target: user!.id, ip, details: { issuer: this.cfg!.issuer } });
      } else {
        [user] = await this.db.insert(users).values({ email, displayName: name, oidcSubject: subject, passwordHash: null }).returning();
        await this.audit.record({ actorId: user!.id, action: "user.created", target: user!.id, ip, details: { via: "oidc", issuer: this.cfg!.issuer } });
      }
    }
    if (user!.disabled) {
      await this.audit.record({ actorId: user!.id, action: "auth.login_failed", ip, details: { method: "oidc", reason: "disabled" } });
      throw new OidcLoginError("disabled", "This account is disabled");
    }
    return this.auth.startSession(user!.id, ip, "oidc");
  }
}
