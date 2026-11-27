# Permissions

People get **roles**; a role is a set of **grants**; a grant is an **action** with an optional **scope**
(site, preference group, instance type). An empty scope field means "any". `admin` implies every action.

## The module tree

In **Users and roles → Roles**, a role is drawn as a tree: the role at the root, the app's modules as branches, and the
actions as leaves. Lit leaves are what the role can do; each one shows where it applies ("Everywhere", or for example
"RefArch · Checkout · Dev, Staging"). Click a leaf to turn it on or off, click its scope to edit it as a site × environment
grid.

```mermaid
flowchart LR
  R((Role)) --> P[Preferences]
  R --> C[Changesets]
  R --> S[Secrets]
  R --> B[Backups]
  R --> SI[Sites]
  R --> A[Administration]
  P --> P1[read]
  P --> P2[edit]
  C --> C1[approve]
  C --> C2[publish]
  S --> S1[reveal_secret]
  B --> B1[backup]
  B --> B2[restore]
  SI --> SI1[manage_sites]
  A --> A1[admin]
```

## Actions and how they can be limited

| Action | What it allows | Can be limited to |
|---|---|---|
| `read` | See a site and its values (secrets stay masked) | site |
| `edit` | Propose values in a changeset | site × group × instance |
| `approve` | Approve or reject changesets | site × group × instance |
| `publish` | Publish or schedule approved changesets | site × group × instance |
| `reveal_secret` | See a secret value (audited), export it in XML | site × group × instance |
| `backup` | Take and download backups | everywhere only |
| `restore` | Time machine and restore values from a backup (as a changeset) | everywhere only |
| `manage_sites` | Create and delete sites | everywhere only |
| `admin` | Everything, including users, roles, rules, connections, audit log | everywhere only |

"Everywhere only" means the server checks the action without a scope, so a limited grant would never match; the UI does
not offer a scope for them.

A changeset needs the permission on **every** item: approving a changeset that touches Production needs `approve` on
Production for each of its preferences.

## How a check is decided

```mermaid
flowchart TD
  Q[User wants action X<br/>on site S, group G, instance I] --> G{Any grant of the user's roles<br/>with action X or admin}
  G -- no --> N[Denied]
  G -- yes --> M{Grant site empty or S<br/>and group empty or G<br/>and instance empty or I}
  M -- for at least one grant --> Y[Allowed]
  M -- for none --> N
```

## Ready-made roles

| Role | Grants |
|---|---|
| Reader | `read` everywhere |
| Editor | `read`; `edit` on Development and Staging |
| Reviewer | `read`; `approve` everywhere |
| Publisher | `read`; `approve`, `publish`, `backup` everywhere |
| Admin | `admin` |

Start from one and change it, or build a team role (for example "Catalog team": edit only the Catalog group on one site).

## Try as

The **Try as** panel picks a person and a place and answers yes or no with the reason, using the same rule as the server.
The **In plain words** panel writes the role out as sentences, including what it cannot do.

## Rules that always hold

- At least one admin must remain: the last admin can't be removed, disabled or stripped of the role.
- Self-approval is off unless an [approval rule](changesets.md#approval-rules) allows it.
- Revealing a secret is always written to the audit log, allowed or denied.
