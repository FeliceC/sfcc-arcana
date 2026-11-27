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

> **State:** the routing above is the design. Publishing to SFCC is **not built yet**: today publish makes the values
> current in sfcc-arcana, and you can carry them to SFCC with the [XML export](import-export.md#export).

## Two ways to publish (planned)

```mermaid
flowchart TD
  P[Published changeset] --> C{Channel}
  C -->|xml_ci| X[XML site import<br/>built by sfcc-arcana]
  X --> CI[Your CI imports it<br/>into the instance]
  C -->|direct| D[OCAPI Data API<br/>PATCH preference groups]
  D --> STG[Development / Staging]
  X -.-> V[Then a drift check reads SFCC back]
  D -.-> V
```

## Connections

**Administration → SFCC connections** stores, per instance: name, kind, host name, API client id and client secret.

- The host must be a plain host name (no scheme, path, port or credentials), so the server can't be pointed at arbitrary
  URLs.
- The client secret is encrypted with the master key and never returned by the API.
- **Test** asks SFCC for a token and makes a cheap authenticated call; the result is kept on the connection.

The OCAPI client (`apps/server/src/sfcc/client.ts`) is written against the documented shape of the Data API but **has not
yet been verified on a real sandbox** (token flow, preference group paths, how passwords come back). All of that is isolated
in that one file.

## Drift (comparison logic only)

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

Secret values never appear in a drift report. The comparison exists and is tested; reading SFCC on a schedule and showing
the report in the UI are still to do.
