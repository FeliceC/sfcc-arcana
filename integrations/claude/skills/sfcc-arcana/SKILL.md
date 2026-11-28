---
name: sfcc-arcana
description: Look up and propose changes to Salesforce B2C Commerce site preferences through sfcc-arcana. Use when the user asks about a site preference value, its history, a changeset, drift with SFCC, or wants to change preference values on one or more sites.
---

# sfcc-arcana

sfcc-arcana keeps SFCC site preferences as a reviewed source of truth. Through its MCP server you act **as the person whose
token you use**, with their permissions. You can read, and with a "read and propose" token you can draft changesets.
**You can never approve, publish, send to SFCC or reveal secrets**: people do that in the app.

## Setup

1. In sfcc-arcana, open **API tokens**, create a token (read only, or read and propose) and copy it.
2. Export it, e.g. `export SFCC_ARCANA_TOKEN=arc_…`, then add the server:

```sh
claude mcp add --transport http sfcc-arcana https://<your sfcc-arcana>/api/mcp --header "Authorization: Bearer $SFCC_ARCANA_TOKEN"
```

or in the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "sfcc-arcana": {
      "type": "http",
      "url": "https://<your sfcc-arcana>/api/mcp",
      "headers": { "Authorization": "Bearer ${SFCC_ARCANA_TOKEN}" }
    }
  }
}
```

## Tools

| Tool | Use it to |
|---|---|
| `list_sites` | see the sites you can work on (SFCC site ids) |
| `search_preferences` | find a preference by part of its attribute id or group; check its type and allowed values |
| `get_values` | read current values of a site, per instance type (development, staging, production) |
| `value_history` | see who changed a value, when and why |
| `list_changesets`, `get_changeset` | see what is in progress and what each changeset contains |
| `get_drift` | see where SFCC differs from sfcc-arcana |
| `create_changeset`, `set_values`, `submit_changeset` | propose changes (read and propose tokens only) |

## How to propose a change

1. **Look before you write.** Use `search_preferences` to get the exact attribute id and type, and `get_values` for the
   current value on each site and instance type you will touch. Values must fit the type: numbers for int and double,
   `true`/`false` for boolean, one of the allowed values for enums, arrays for set types.
2. **One changeset per intent.** Create it with a title that says what changes and why, e.g.
   "Raise maxBasketItems to 60 on staging for EU sites (basket limit complaints)". Reviewers read it.
3. **Set only what is needed**, for the instance types the user asked for. Don't guess production: ask.
4. **Show the user** the values you set (site, instance type, old → new) before submitting.
5. **Submit for review** only when the user agrees. Then tell them it waits for approval in sfcc-arcana; you can't approve
   or publish it, and should not suggest ways around that.

## Rules

- Secret preferences show as `(secret)` and can't be set through tools: tell the user to set them in the app.
- If a tool says you can't see a site or edit a value, that is the person's permission: don't retry with other ids.
- Never put values from `get_values` into places outside this conversation unless the user asks.
