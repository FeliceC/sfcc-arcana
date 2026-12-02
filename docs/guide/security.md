# Security

## Secrets

Preferences of type password and SFCC client secrets are encrypted in the application before they reach the database.

```mermaid
flowchart LR
  P[Plain value] --> E[AES-256-GCM<br/>random 96-bit nonce]
  K[Master key<br/>never in DB or backups] --> E
  A[Context: site · preference · instance · locale] -->|additional data| E
  E --> B[(secret_blobs<br/>key version · nonce · ciphertext+tag)]
```

- The context is bound to the ciphertext, so a blob copied onto another preference fails to decrypt.
- Each blob records the key version, so the key can be rotated by re-encrypting.
- Seeing a secret needs `reveal_secret` on its site × group × instance; every reveal and every refused reveal is audited.
- Secrets are masked in import reports, left out of drift reports, and left out of XML exports without `reveal_secret`.

### The master key

Resolved in this order:

```mermaid
flowchart TD
  A{ARCANA_MASTER_KEY set?} -- yes --> K[use it]
  A -- no --> B{ARCANA_MASTER_KEY_FILE set?}
  B -- yes --> F[read the file<br/>e.g. a Docker secret]
  B -- no --> C{/data/keys/master.key exists?}
  C -- yes --> R[read it]
  C -- no --> G[generate 32 random bytes<br/>file mode 0600]
```

The generated key makes installation one command, but it then lives on the same host as the database. Copy it somewhere
safe: **losing it makes every stored secret unrecoverable**. For stronger separation, use a Docker secret.

What encryption protects: a stolen database dump or backup file. What it does not protect: a compromised running server,
which must hold the key to use the secrets.

## Data at rest

| Where | How it is protected |
|---|---|
| Secrets in the database | Encrypted by the application (above) |
| Backup files | Encrypted whole with the master key (AES-256-GCM): see [Backups](backups.md) |
| Everything else in the database (values, emails, history, audit log) | **Not encrypted by the application**: use an encrypted disk |

PostgreSQL has no built-in encryption of its data files, and encrypting every value in the application would rule out
filtering and searching in SQL. So the database relies on disk encryption: FileVault or BitLocker on a workstation, LUKS
on a Linux server, an encrypted volume on a cloud provider. Treat this as a requirement of the installation.

The import preview masks the values of secrets, including the ones only *proposed* as secrets because of their name, so a
dry run never shows a credential in clear.

## Sign-in and sessions

- Passwords are hashed (scrypt) and at least 12 characters.
- Optional single sign-on with OpenID Connect: authorization code flow with PKCE, state and nonce; the ID token's signature,
  issuer, audience and nonce are checked. New people get no role; a local account is linked only to a provider-verified
  email. See [Install → Single sign-on](install.md#single-sign-on-openid-connect).
- Single sign-on settings are changed by admins only and written to the audit log; the client secret is encrypted with the
  master key, is never sent back to the browser, and can only be replaced. **Test** makes the server fetch the issuer URL an
  admin typed, so only admins can make the server call an address of their choice.
- A session is a random token in an `HttpOnly`, `SameSite=Strict` cookie; only its SHA-256 is stored. Sessions last
  `ARCANA_SESSION_HOURS` (12). Set `ARCANA_SECURE_COOKIES=true` behind HTTPS.
- Disabling a user ends their sessions at the next request, and closes their live connections within a heartbeat.

## Account security

Everyone with a local password finds **their account page** by clicking their name at the bottom of the sidebar. People
who sign in with single sign-on have no password here: their provider handles password and multi-factor sign-in.

### Changing your password

Type the current password and the new one (at least 12 characters). A wrong current password is refused with the same
message whatever the reason. On success this browser stays signed in, every other session of yours ends at once and its
open tabs are closed. The change is written to the audit log, without the password. Admins can still set a new password
for someone else from **Users and roles**.

### Two-factor authentication (TOTP)

Optional, per person, for local accounts. It works with any authenticator app (Google Authenticator, 1Password, Authy,
Bitwarden…): codes of 6 digits, renewed every 30 seconds (RFC 6238, SHA-1).

1. **Set up** shows a QR code, and the key to type in if the app can't scan it.
2. Type the code the app shows: two-factor is on.
3. Eight **recovery codes** appear, **only this once**. Save them in a password manager: each one replaces a code once,
   if the phone is lost.

From then on, signing in takes two steps: the password, then a code. The password alone never opens a session: it gives a
sign-in challenge that lasts 5 minutes and is good for one session only.

- A code from the previous or the next 30 seconds is accepted (clocks drift); a code already used is refused, even within
  its 30 seconds.
- After 5 wrong codes the challenge is void and the password must be typed again; more than 10 wrong codes in 5 minutes
  refuse further codes for that person until older challenges expire. Every wrong code is in the audit log as a failed
  sign-in.
- The secret is encrypted with the master key, like the other secrets, and bound to its user. Recovery codes are kept
  only as SHA-256 hashes.
- Setting two-factor up needs the password, and turning it off needs the password **and** a code (or a recovery code), so a
  browser left open is not enough.
- Five wrong passwords or codes on the account page (password change, two-factor on or off) within 15 minutes block those
  actions for 15 minutes; every wrong answer is in the audit log (`auth.account_check_failed`).
- API tokens and MCP tokens are separate credentials and are not affected. Single sign-on is not affected either: the
  provider does its own multi-factor check.

**Lost phone and no recovery codes?** An admin opens the person in **Users and roles → Edit** and clicks
**Reset two-factor**: the person signs in with the password alone, and can set two-factor up again. The reset is in the
audit log. Requiring two-factor for admins is not available yet.

Password changes, two-factor on and off, admin resets and the use of recovery codes are in the audit log; none of them is
ever sent to outgoing webhooks.

## Incoming webhooks

An incoming webhook acts as the person who created it, with their permissions at the time of the call, and never beyond
proposing. `release.deployed` is the one action that leads to a publication, and it authorizes nothing: it publishes only
changesets that someone with publish permission set to wait for that tag on that SFCC connection, as that person. Status,
contents and permission are checked again at that moment, as for a scheduled publication; a changeset edited after the
wait was set stops waiting. Whoever holds the URL can choose *when* a waiting changeset goes out, not *what*. See
[Webhooks](webhooks.md).

## Audit log

Writes are recorded with actor, time, IP and details: sign-ins (also failed ones), changeset steps, approvals,
publications, schedules, secret reveals, role and user changes, rules, connections, imports, exports, backups, sites.
**Administration → Audit log** shows it in plain sentences, filtered by category: changesets, secrets, sign-ins, people
and roles, SFCC and export, backups, and integrations (webhooks, API tokens, the assistant). The Status column shows the
outcome of steps that can succeed or fail.

## Live connection

The WebSocket at `/api/live` uses the same session cookie. Browsers send cookies on cross-site WebSocket handshakes too, so
the server also checks that the `Origin` matches the page's host (`Host` or `X-Forwarded-Host`, plus
`ARCANA_ALLOWED_ORIGINS`). No data travels on it: it says *who is where* and *something changed*, and each browser reloads
through the API with its own permissions. See [Live presence](live.md).

## Network

The database is not published on the host. The app makes outbound calls only to SFCC: the instance hosts you configure and the Account Manager token endpoint.