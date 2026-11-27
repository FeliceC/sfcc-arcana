# Import and export

## Import

**Import** takes an SFCC **site export** (zip), a single `preferences.xml`, or the metadata alone
(`system-objecttype-extensions.xml`), shows what would change, and only writes on confirmation.

### First import: metadata, then values

sfcc-arcana needs to know a preference (its group and type) before it can hold a value for it. That information is in the
**metadata**, not in `preferences.xml`. So the first time:

1. In Business Manager, export the site **with the metadata** (Site Import & Export: tick the sites' preferences and
   *Meta Data*). The zip then holds `meta/system-objecttype-extensions.xml` next to `sites/<id>/preferences.xml`.
   You can also upload the metadata XML alone first.
2. The import page shows two steps: **preferences defined** (how many are known) and **values**. Values for preferences
   that are not defined yet are listed as *unknown* with a reminder to add the metadata.
3. New preferences whose name looks like a credential (`password`, `token`, `api key`, `secret`…) and whose type is text
   are proposed as **secrets**, ticked: they are then stored encrypted and hidden. Untick the false positives.

```mermaid
flowchart TD
  F[zip or XML] --> M{Metadata inside?}
  M -- yes --> D[New preferences defined<br/>admin only]
  M -- no --> K{Preferences already known?}
  D --> V
  K -- yes --> V[Values compared with now]
  K -- no --> U[Listed as unknown:<br/>add the metadata]
  V --> B{Value already here?}
  B -- no, and 'use as current state' ticked --> C[Written as the current state<br/>version 1, no changeset]
  B -- yes, different --> CS[Draft changeset<br/>usual approvals]
  B -- same --> S[Unchanged]
```

**Use as the current state** (admin only, on by default) is for the first import: values that sfcc-arcana does not hold yet
are written directly as the current state, since they describe what is already live in SFCC and there is nothing to
approve. Values that differ from ones already here always go into a changeset. Without the option, everything goes into
the changeset.

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant App as sfcc-arcana
  participant DB as Postgres
  U->>App: drop zip or XML (dry run)
  App->>App: read only sites/*/preferences.xml, sites/*/site.xml, meta/*.xml<br/>refuse any DOCTYPE, skip other files
  App->>DB: compare with current values (secrets decrypted only to compare)
  App-->>U: report: new sites, new definitions, current state, changes,<br/>unchanged, unknown, invalid, not allowed, skipped files, warnings
  U->>App: confirm
  App->>App: parse again (a broken file stops here)
  App->>DB: backup (import)
  App->>DB: create new sites and definitions, if allowed
  App->>DB: values new here → current state (if chosen)
  App->>DB: values that differ → draft changeset "Import <file> · <time>"
  App-->>U: summary, or the changeset to review
```

What decides what:

| In the file | Needs | Otherwise |
|---|---|---|
| A site that does not exist here | `manage_sites` | the import stops and says why |
| A preference not defined here | `admin` | the import stops and says why |
| Using the file as the current state | `admin` | not offered |
| A value | `edit` on that site × group × instance | counted as "not allowed" and left out |
| A value equal to the current one | | counted as unchanged |
| A value that does not fit its type | | listed as invalid and left out |
| `all-instances` | | applied to development, staging and production |
| Sandbox values, `standard-preferences`, custom object definitions | | skipped |

Secret values in the report are masked. Large files are refused above `ARCANA_IMPORT_MAX_MB` (default 50).

The reader was checked against a real site export from SFCC 26.10 (8 sites, 200 preferences, about 2,100 values).

> **Export files hold secrets in clear.** A site export from Business Manager writes every preference value as plain
> text, API keys and passwords included. Treat the zip as sensitive and delete it once imported.

### Reviewing a large changeset

The changeset page is built for hundreds of rows: values grouped by site and preference group, search, filters by site,
environment and kind (changed, new, same as now), a dense *now → proposed* table, and **viewed** marks to track progress
(kept in your browser, reset when the changeset changes). The author can drop the values that turned out equal to the
current ones in one click, or discard the whole changeset.

## Export

**Export XML** on a site page downloads a zip laid out as an SFCC site import:
`arcana_preferences_<time>/sites/<site id>/preferences.xml`, with the current values of every instance type.

```mermaid
flowchart LR
  V[Current values<br/>highest version per key] --> F{Secret?}
  F -- no --> X[preferences.xml]
  F -- yes, and you have reveal_secret there --> D[decrypt] --> X
  F -- yes, without reveal_secret --> O[left out<br/>count shown after download]
  X --> Z[zip] --> CI[Your CI or<br/>Business Manager import]
```

Every export is written to the audit log with the sites and the number of secrets left out.

> Like the import, the XML format is **not yet verified against a real SFCC import**. The builder is one function in
> `apps/server/src/export/xml.ts`.
