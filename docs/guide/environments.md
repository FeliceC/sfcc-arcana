# Environments and SFCC

## Where each value goes

Values are kept per **instance type**: development, staging, production. sfcc-arcana **never writes to production**.
Production values are written to staging and reach production through SFCC replication.

```mermaid
flowchart LR
  subgraph app[sfcc-arcana]
    VD[Development values]
    VS[Staging values]
    VP[Production values]
  end
  subgraph sfcc[SFCC]
    DEV[Development instance]
    STG[Staging instance]
    PRD[Production instance]
  end
  VD --> DEV
  VD -->|development values on staging| STG
  VS --> STG
  VP -->|production values on staging| STG
  STG ==>|SFCC data replication| PRD
  VP -. never written directly .-x PRD
```

> **State:** built and tested against a simulated SFCC, **not yet tried on a real instance**. Publishing a changeset makes
> its values current in sfcc-arcana; sending it to SFCC is a separate step on the published changeset.

## Two ways to publish

```mermaid
flowchart TD
  P[Published changeset] --> C{Channel}
  C -->|xml_ci| X[XML site import<br/>built by sfcc-arcana]
  X --> CI[Your CI imports it<br/>into the instance]
  C -->|direct| D[B2C Commerce API Preferences<br/>PATCH preference groups]
  D --> STG[Development / Staging]
  X -.-> V[Then a drift check reads SFCC back]
  D -.-> V
```

## Connections

**Administration → SFCC connections** stores, per instance: a name, the **organization ID** (`f_ecom_{realm}_{instance}`,
shown in Business Manager), the realm's **short code** (Business Manager → Administration → Site Development → Salesforce
Commerce API Settings), and an Account Manager API client ID and secret. sfcc-arcana talks to the **B2C Commerce API (SCAPI)
Preferences**, an Admin API.

- The instance type comes from the organization ID (`prd`, `stg`, `dev`, or a sandbox). Production connections are
  read-only.
- Both fields are checked against fixed patterns, so the server only ever calls `account.demandware.com` and
  `{short code}.api.commercecloud.salesforce.com`.
- The client secret is encrypted with the master key and never returned by the API.
- **Test** asks Account Manager for a token and reads the custom preferences of the first site; the result is kept on the
  connection.

The API client in Account Manager needs the **Salesforce Commerce API** role on that instance and, in Allowed Scopes,
`sfcc.preferences` (read) or `sfcc.preferences.rw` (read and write, needed to publish). A client made for OCAPI does not
work with SCAPI, and the other way round.

| Call | Request | Scope |
|---|---|---|
| Token | `POST https://account.demandware.com/dwsso/oauth2/access_token`, Basic client ID:secret, `grant_type=client_credentials`, `scope=SALESFORCE_COMMERCE_API:{realm}_{instance} sfcc.preferences` | one instance per token |
| Read | `GET …/configuration/preferences/v1/organizations/{organizationId}/site-preference-groups/{group}/{instance type}?siteId=…&maskPasswords=true` | `sfcc.preferences` |
| Write | `PATCH` on the same path, `c_`-prefixed attributes | `sfcc.preferences.rw` |

These come from the official reference and the `commerce-sdk` sources; they **have not yet been run against a real
instance**. The client is isolated in `apps/server/src/sfcc/client.ts`.

## Sending a changeset to SFCC

On a published changeset, **On SFCC → Send to <connection>** (needs `publish` on every value sent). Each kind of connection
receives what the routing above says:

| Connection | Receives |
|---|---|
| development, sandbox | development values |
| staging | development, staging and production values (production by replication) |
| production | nothing: read-only |

For each preference group sfcc-arcana takes a backup of its own data, **reads what SFCC holds** (kept in the send's log;
secrets only as "set" or "empty"), **writes** the values with one `PATCH`, then **reads back** and marks the group
"written and read back the same" or lists the values that differ. Every send is in the audit log. Localized values are not
sent yet: their shape in the API is still to be checked on a real instance.

The XML export stays available for teams that import through their CI.

## Drift

Drift is when SFCC holds a value different from the one in sfcc-arcana, for example after someone changed it in Business
Manager. The rule is to **report, never overwrite**.

```mermaid
flowchart LR
  A[Values in sfcc-arcana] --> C[compareValues]
  S[Values read from SFCC] --> C
  C --> K1[changed]
  C --> K2[missing in SFCC]
  C --> K3[only in SFCC]
  C --> K4[secret, can't verify<br/>SFCC masks it]
  K1 & K2 & K3 & K4 --> R[Report: nothing is changed]
```

**Drift → Check now** on a connection (needs `publish`) reads every preference group of every site for that connection's
instance type and compares it with the current values. The report lists each difference with both values, filterable and
searchable; each person sees only the sites and groups they may read. Differences are never fixed by themselves: pick some
and **take SFCC's values into a changeset**, which then goes through the usual approvals, or publish sfcc-arcana's value.

Secret values never appear in a drift report. Values SFCC masks (password type) can't be compared and are listed as such.
Localized values are not compared yet. A scheduled check is not built: checks run when someone asks.
