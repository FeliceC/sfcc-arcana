# Backups and restore

A backup is a logical copy of every table (except sign-in sessions) as gzipped JSON, read in one transaction, then
**encrypted whole** with the master key (AES-256-GCM) and written as `<name>.json.gz.enc`, with a SHA-256 checksum checked
on download and on restore. Without the key a backup file is unreadable: no emails, values or history in clear, and a
changed byte or a different key makes it fail to open.

**The master key is never included**, so keep a copy of it somewhere else. Losing the key makes every backup, not only
the secrets, unrecoverable. A downloaded backup stays encrypted too, so it can only be restored where the same key is loaded.

Backups written before encryption (`.json.gz`) are refused: take a new backup after upgrading.

## When they are taken

```mermaid
flowchart LR
  T1[Automatic schedule<br/>set in Backups and restore] --> B[(Backup file<br/>app-data:/data/backups)]
  T2[Back up now<br/>needs backup] --> B
  T3[Before every publication<br/>now or scheduled] --> B
  T4[Before an import] --> B
  T5[Before deleting a site] --> B
  T6[Before a full restore] --> B
```

The schedule is set on the **Backups and restore** page by an admin: off, every 1, 6 or 12 hours, every day or every
week at a time of day, and how many automatic backups to keep. It is stored in the database and applies without a
restart. `ARCANA_BACKUP_INTERVAL_HOURS`, `ARCANA_BACKUP_AT` (UTC `HH:MM`) and `ARCANA_BACKUP_KEEP` only give the starting
values until someone saves the schedule from the page.

| Trigger | Kept |
|---|---|
| `scheduled` | the last N, as set in the schedule (default 30) |
| `manual`, `pre_publish`, `import`, `pre_delete`, `pre_restore` | until an admin deletes them |

Anyone with `backup` can see and download backups. Deleting one needs `admin`, asks for confirmation and is written to
the audit log; the file is removed from the server.

## Going back: three ways

```mermaid
flowchart TD
  Q{What do you need back?}
  Q -- values as they were at a moment --> TM[Time machine<br/>reads the value history]
  Q -- values as they are in a backup file --> RV[Restore values<br/>on a backup row]
  Q -- everything: users, roles, history --> CLI[Full restore<br/>command line]
  TM --> CS[Draft changeset with the differences]
  RV --> CS
  CS --> AP[Review, approvals, publish<br/>like any other changeset]
  CLI --> PRE[Backup of the current state] --> ALL[All tables replaced<br/>everyone signed out]
```

**Time machine.** Pick a date and time (and optionally one site). Because the value history is append-only, every past
state is still in the database. sfcc-arcana compares the values of that moment with the current ones and shows what would
change before doing anything; **Create the changeset** puts the differences in a draft changeset. Values that did not exist
at that moment are cleared. Secrets are decrypted only to compare and are re-encrypted in the changeset.

**Restore values** on a backup does the same from the values held in that backup file: useful when the history itself is
not trusted, or the backup comes from another installation with the same master key.

Both need the `restore` permission, and only the values you can `edit` are included (the rest are counted and left out).
Nothing becomes current until the changeset is approved and published.

**Full restore** replaces every table (values, history, users, roles, rules, connections) with the content of a backup
and signs everyone out. It is for disaster recovery, so it runs from the command line, not from the UI:

```sh
docker compose exec app node apps/server/dist/cli/restore.js /data/backups/<file>.json.gz.enc        # shows what is inside
docker compose exec app node apps/server/dist/cli/restore.js /data/backups/<file>.json.gz.enc --yes  # restores
```

It refuses a backup it can't decrypt with the master key that is loaded, takes a `pre_restore` backup
first, and keeps the list of backup files as it is, so the restore can itself be undone.

> Clearing a value publishes an empty `<preference>` element in the XML export. That SFCC treats it as "remove the value"
> is **not yet verified** on a real instance.

## Emptying everything

**Administration → Sites → Empty everything** (admins only) removes every site, preference definition, value with its
history, changeset, approval and publication record from sfcc-arcana, with the secrets they hold and the permissions and
approval rules limited to a site. SFCC is never touched. People, roles, global permissions and rules, SFCC connections,
backups and the audit log stay. You confirm by typing a phrase; a `pre_delete` backup is taken first, so a full restore
brings everything back, and the audit log records who did it and how much was removed. It is refused while an import is
running, and everyone connected sees a bar while it runs.

## Deleting a site

Deleting a site removes its values and their history, its changeset items and encrypted blobs, and the grants and
approval rules scoped to it. A `pre_delete` backup is taken first and its id is written in the audit entry. The UI asks
you to type the site id to confirm.
