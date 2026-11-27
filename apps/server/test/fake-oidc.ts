import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { expect } from "vitest";
import type { OidcService } from "../src/auth/oidc.service";

/** A tiny OpenID provider: discovery, JWKS, and a token endpoint that returns a signed id_token for the last code. */
export async function startFakeProvider(clientId = "arcana") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256", use: "sig" };
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  let issuer = "";
  let nextClaims: Record<string, unknown> = {};
  let lastChallenge = "";
  const idToken = (claims: Record<string, unknown>) => {
    const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
    const body = b64({ iss: issuer, aud: clientId, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...claims });
    return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
  };
  const server: Server = createServer((req, res) => {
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

  /** Goes through start → provider → finish, as the browser would, with these claims in the id_token. */
  async function signIn(oidc: OidcService, claims: Record<string, unknown>, publicUrl = "http://arcana.test") {
    const { url, pending } = await oidc.start();
    const u = new URL(url);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe(`${publicUrl}/api/auth/oidc/callback`);
    lastChallenge = u.searchParams.get("code_challenge")!;
    nextClaims = { nonce: pending.nonce, ...claims };
    return oidc.finish({ code: "good-code", state: pending.state }, pending);
  }

  return { issuer, signIn, close: () => server.close() };
}
