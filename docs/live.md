# Live presence

Every open tab keeps one WebSocket to `/api/live` on the same port as the app.

## What you see

- **Top right**: who is online, as avatars. People on your page have a coloured ring; someone editing a value pulses.
  Click to see where each person is, with **Go** to follow them.
- **Preferences**: a cell another person has open takes their colour and initials; a pencil means they are editing it.
- **Live updates**: changesets, the "to review" badge, published values and backups refresh by themselves when someone else
  changes them, or when a scheduled publication runs.

## How it works

```mermaid
sequenceDiagram
  autonumber
  participant A as Tab of Anna
  participant H as Live hub (server)
  participant M as Tab of Marco
  A->>H: handshake with session cookie, Origin checked
  H-->>A: hello
  A->>H: here: prefs · site RefArch · cell checkoutMode|development · editing
  H-->>M: presence: Anna, prefs, RefArch, checkoutMode, editing
  Note over H,M: if Marco can't see RefArch:<br/>Anna is shown as "elsewhere", no site, no cell
  M->>H: (via the API) POST /api/changesets/…/review
  H-->>A: changed: [changesets]
  A->>A: reloads the changesets through the API
```

- **No data on the socket**: only locations and topic names (`changesets`, `values`, `sites`, `access`, `backups`,
  `connections`). Each browser reloads through the API with its own permissions.
- Presence is trimmed per viewer: a location on a site you can't see is shown as "elsewhere".
- A heartbeat every 25 seconds drops dead tabs and closes tabs whose session ended (sign-out, expiry, disabled user).
- Tabs reconnect by themselves with backoff.

## Limits

- Presence lives in the memory of the app process: run **one** app container. With several replicas people on different
  replicas would not see each other (a shared bus such as Postgres `LISTEN/NOTIFY` would be needed).
- Everyone signed in can see the names of who is online.
- Behind a proxy, WebSocket upgrades must be passed through: see [Install](install.md#behind-a-reverse-proxy).
