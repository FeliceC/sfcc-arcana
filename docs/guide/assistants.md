# Assistants: MCP server and API tokens

sfcc-arcana has an [MCP](https://modelcontextprotocol.io) server at `/api/mcp` (Streamable HTTP), so an AI client such as
Claude Code can look up preferences and propose changes. It runs **as the person whose token it uses**, through the same
permission checks as the web app, and can at most propose: approvals and publishing stay with people.

```mermaid
flowchart LR
  C[AI client<br/>Claude Code, …] -- Bearer arc_… --> M[/api/mcp/]
  M --> T{Token}
  T -- read --> R[Read tools]
  T -- read and propose --> R & P[Propose tools]
  P --> D[Draft changeset<br/>“proposed by an assistant”]
  D --> H[People review, approve, publish]
```

## API tokens

**API tokens** (in the sidebar) lets each person create tokens for themselves:

- **Level**: *read only*, or *read and propose*.
- **Validity**: 7, 30 or 90 days; never longer.
- Shown once; only a SHA-256 is stored. Revoke any time; a revoked or expired token, or one whose owner is disabled, stops
  working at once.
- A token can't create tokens, and it is not a login session: it works only at `/api/mcp`.

## Tools

| Tool | Level | What it does |
|---|---|---|
| `list_sites` | read | sites the person can see |
| `search_preferences` | read | definitions: type, group, allowed values, secret or not |
| `get_values` | read | current values of a site; secrets as `(secret)` |
| `value_history` | read | versions of a value with author and reason |
| `list_changesets`, `get_changeset` | read | changesets and their values; secrets as `(secret)` |
| `get_drift` | read | last drift check per connection, or its differences |
| `create_changeset` | propose | a draft marked "proposed by an assistant (token name)" |
| `set_values` | propose | values into one's own draft, within edit permission; **secret preferences are refused** |
| `submit_changeset` | propose | sends the draft for review |

There is no tool to approve, reject, publish, send to SFCC, reveal a secret, administer, or empty the data, whatever the
token's level or its owner's role. Every proposal is in the audit log with the token's name.

## Connecting Claude Code

```sh
export SFCC_ARCANA_TOKEN=arc_…
claude mcp add --transport http sfcc-arcana https://<your sfcc-arcana>/api/mcp --header "Authorization: Bearer $SFCC_ARCANA_TOKEN"
```

A ready-made skill that explains the tools and how to propose a change is in
[`integrations/claude/skills/sfcc-arcana`](../../integrations/claude/skills/sfcc-arcana/SKILL.md): copy it to
`.claude/skills/sfcc-arcana/` in your project or to `~/.claude/skills/`.

## The built-in assistant

**Administration → Assistant** turns on a chat inside sfcc-arcana: a button at the bottom right of every page opens it, the conversation follows you from page to page and the assistant knows which site you are looking at. An admin gives it an Anthropic
API key, stored encrypted with the master key and never shown again, and chooses:

- **What it may do**: *read only*, or *read and propose* (draft changesets within each person's edit permission).
- **Thoroughness**: quick, balanced or thorough (the model's effort; more is slower and costs more).

It runs on the server with the same tools as the MCP server, as the person asking, and only for people with a role that
can read preferences; each person may ask 30 questions an hour, so the key's bill and the server's memory stay bounded. Model `claude-opus-5-5`, with
server-side fallback on a refusal. Each question may use at most 10 tool calls before it must answer; tool results longer
than 60,000 characters are cut and the model is told so. Conversations are kept in memory for an hour (one app
container), never in the database. The audit log records that a question was asked, which tools ran and which changesets
were drafted, not the text.

## What leaves sfcc-arcana

The AI client receives what the tools return: preference names and the values the person can see, never secret values.
Where the client sends that (for example to its model provider) is up to the client and its settings.

With the built-in assistant, the questions and what its tools return for the person asking go to Anthropic through the
organization's API key; secret values never do. The page says so to everyone who uses it.
