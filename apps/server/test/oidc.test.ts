import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { makeApp } from "./helpers";
import { OidcLoginError, OidcService } from "../src/auth/oidc.service";

/** A tiny OpenID provider: discovery, JWKS, and a token endpoint that returns a signed id_token for the last code. */
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256", use: "sig" };
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
let server: Server;
let issuer = "";
let nextClaims: Record<string, unknown> = {};
let lastChallenge = "";

function idToken(claims: Record<string, unknown>) {
  const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
  const body = b64({ iss: issuer, aud: "arcana", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...claims });
  return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url!, issuer);
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/.well-known/openid-configuration") {
      return res.end(JSON.stringify({
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
      }));
    }
    if (url.pathname === "/jwks") return res.end(JSON.stringify({ keys: [jwk] }));
    if (url.pathname === "/token") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const p = new URLSearchParams(body);
        const challenge = createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url");
        if (p.get("code") !== "good-code" || challenge !== lastChallenge) { res.statusCode = 400; return res.end(JSON.stringify({ error: "invalid_grant" })); }
        res.end(JSON.stringify({ access_token: "at", token_type: "Bearer", id_token: idToken(nextClaims) }));
      });
      return;
    }
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    ARCANA_OIDC_ISSUER: issuer, ARCANA_OIDC_CLIENT_ID: "arcana", ARCANA_OIDC_CLIENT_SECRET: "s3cret",
    ARCANA_PUBLIC_URL: "http://arcana.test", ARCANA_OIDC_LABEL: "Acme SSO",
  });
});
afterAll(() => {
  server.close();
  for (const k of ["ARCANA_OIDC_ISSUER", "ARCANA_OIDC_CLIENT_ID", "ARCANA_OIDC_CLIENT_SECRET", "ARCANA_PUBLIC_URL", "ARCANA_OIDC_LABEL"]) delete process.env[k];
});

async function signIn(oidc: OidcService, claims: Record<string, unknown>) {
  const { url, pending } = await oidc.start();
  const u = new URL(url);
  expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  expect(u.searchParams.get("redirect_uri")).toBe("http://arcana.test/api/auth/oidc/callback");
  lastChallenge = u.searchParams.get("code_challenge")!;
  nextClaims = { nonce: pending.nonce, ...claims };
  return oidc.finish({ code: "good-code", state: pending.state }, pending);
}

describe("OpenID Connect", () => {
  it("creates a user with no permissions, links only verified emails, refuses disabled users and bad state", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const oidc = new OidcService(app.db, app.auth, app.audit);
    expect(oidc.enabled).toBe(true);
    expect(oidc.label).toBe("Acme SSO");

    // New person: account created just in time, no roles.
    const first = await signIn(oidc, { sub: "u-1", email: "Ada@Example.com", email_verified: true, name: "Ada L" });
    expect(first.user).toMatchObject({ email: "ada@example.com", displayName: "Ada L" });
    expect(await app.perms.grantsFor(first.user.id)).toEqual([]);
    expect((await app.auth.resolve(first.token))?.id).toBe(first.user.id);
    // Same subject again: same user.
    expect((await signIn(oidc, { sub: "u-1", email: "ada@example.com", email_verified: true })).user.id).toBe(first.user.id);

    // Existing local account with the same email: not linked while the email is unverified…
    await expect(signIn(oidc, { sub: "u-2", email: "root@example.com", email_verified: false })).rejects.toMatchObject({ code: "email_taken" });
    // …linked when verified, and the local password keeps working (break-glass).
    expect((await signIn(oidc, { sub: "u-2", email: "root@example.com", email_verified: true })).user.id).toBe(admin.id);
    expect((await app.auth.login("root@example.com", "root password long")).user.id).toBe(admin.id);

    // No email at all: refused.
    await expect(signIn(oidc, { sub: "u-3" })).rejects.toBeInstanceOf(OidcLoginError);

    // Disabled users can't get in.
    await app.db.update((await import("../src/db/schema")).users).set({ disabled: true }).where((await import("drizzle-orm")).eq((await import("../src/db/schema")).users.id, first.user.id));
    await expect(signIn(oidc, { sub: "u-1", email: "ada@example.com", email_verified: true })).rejects.toMatchObject({ code: "disabled" });

    // State mismatch or wrong nonce: refused.
    const { pending } = await oidc.start();
    await expect(oidc.finish({ code: "good-code", state: "other" }, pending)).rejects.toMatchObject({ code: "failed" });

    // An OIDC-only account has no password, so local sign-in can't be used for it.
    await expect(app.auth.login("ada@example.com", "anything at all")).rejects.toThrow();
    await app.close();
  });
});
