# Backups

A backup is a logical copy of every table (except sign-in sessions) as gzipped JSON, read in one transaction, with a
SHA-256 checksum checked on download. Secret values stay encrypted inside it and **the master key is never included**: keep
a copy of the key separately.

## When they are taken

```mermaid
flowchart LR
  T1[Every ARCANA_BACKUP_INTERVAL_HOURS<br/>default 24h] --> B[(Backup file<br/>app-data:/data/backups)]
  T2[Back up now<br/>needs backup] --> B
  T3[Before every publication<br/>now or scheduled] --> B
  T4[Before an import] --> B
  T5[Before deleting a site] --> B
```

| Trigger | Kept |
|---|---|
| `scheduled` | the last `ARCANA_BACKUP_KEEP` (30) |
| `manual`, `pre_publish`, `import`, `pre_delete` | all (remove old files by hand if needed) |

Files are named `arcana-<time>-<trigger>.json.gz` and can be downloaded from **Backups** by anyone with `backup`.

## Restore

> **Not built yet.** The `restore` permission exists, the files contain everything needed, but there is no restore
> command or screen. Until there is, keep backups and the master key, and treat a restore as a manual database operation.

## Deleting a site

Deleting a site removes its values and their history, its changeset items and encrypted blobs, and the grants and
approval rules scoped to it. A `pre_delete` backup is taken first and its id is written in the audit entry. The UI asks
you to type the site id to confirm.
