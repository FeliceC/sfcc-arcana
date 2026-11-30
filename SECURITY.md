# Security

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/FeliceC/sfcc-arcana/security/advisories/new) with the
steps to reproduce, the version or commit, and what an attacker gains.

You will get an answer within 7 days. Once a fix is released, the advisory is published with credit to you, unless you
prefer otherwise.

## Supported versions

Only the latest image (`ghcr.io/felicec/sfcc-arcana:latest`, built from `main`) gets fixes.

## Scope

In scope: the server, the web UI, the Docker image and the MCP server in this repository. Out of scope: a deployment's
own reverse proxy, identity provider or SFCC configuration, and findings that need an admin account to harm the same
installation (admins are trusted by design: see [docs/guide/security.md](docs/guide/security.md)).
