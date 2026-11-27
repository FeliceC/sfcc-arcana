# Import and export

## Import

**Import** takes either an SFCC **site export** (zip) or a single `preferences.xml`, shows what would change, and on
confirmation turns it into a **draft changeset**. Nothing becomes current without the usual review.

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant App as sfcc-arcana
  participant DB as Postgres
  U->>App: drop zip or XML (dry run)
  App->>App: read only sites/*/preferences.xml, sites/*/site.xml, meta/*.xml<br/>refuse any DOCTYPE, skip other files
  App->>DB: compare with current values (secrets decrypted only to compare)
  App-->>U: report: new sites, new definitions, changes, unchanged,<br/>unknown, invalid, not allowed, skipped files, warnings
  U->>App: confirm
  App->>App: parse again (a broken file stops here)
  App->>DB: backup (import)
  App->>DB: create new sites and definitions, if allowed
  App->>DB: draft changeset "Import <file> · <time>"
  App-->>U: link to the changeset
```

What decides what:

| In the file | Needs | Otherwise |
|---|---|---|
| A site that does not exist here | `manage_sites` | the import stops and says why |
| A preference not defined here | `admin` | the import stops and says why |
| A value | `edit` on that site × group × instance | counted as "not allowed" and left out |
| A value equal to the current one | | counted as unchanged |
| A value that does not fit its type | | listed as invalid and left out |
| `all-instances` | | applied to development, staging and production |
| Sandbox values | | skipped |

Secret values in the report are masked. Large files are refused above `ARCANA_IMPORT_MAX_MB` (default 50).

> The reader follows the documented SFCC site export layout and **has not yet been verified against a real export**.
> If your export is read wrongly, the parser is in `apps/server/src/import/parse.ts`.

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
