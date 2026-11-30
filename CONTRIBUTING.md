# Contributing

Thanks for wanting to help. sfcc-arcana guards production settings of Salesforce Commerce Cloud sites, so changes are
reviewed with care, and small pull requests are the only ones that get reviewed quickly.

## Before you write code

- **Bugs:** open an issue with the steps to reproduce, unless the fix is a few lines.
- **Features:** open an issue first and wait for a yes. A pull request for a feature nobody agreed on may be closed,
  however good it is.
- **Security problems:** never in a public issue. See [SECURITY.md](SECURITY.md).

## Pull request rules

The CI enforces the first four; a pull request that fails them is not reviewed.

| Rule | Limit |
| --- | --- |
| Files changed | at most 15 |
| Lines changed (added + removed) | at most 500 |
| Lint, type check, tests, build, Docker build | all green |
| Every commit signed off | `Signed-off-by:` line ([DCO](https://developercertificate.org/)) |
| Purpose | one per pull request: no refactors or fixes on the side |
| Review | one approval from a maintainer ([CODEOWNERS](.github/CODEOWNERS)) |

`package-lock.json` and the generated migrations in `apps/server/drizzle/` do not count towards the size limits. A
change that cannot be split (a dependency upgrade, a generated migration that touches many files) can get the
`large-pr` label from a maintainer: ask in the pull request.

### Signing off

`git commit -s` adds `Signed-off-by: Your Name <you@example.com>`, which certifies that you wrote the change or have the
right to submit it under the project's license (AGPL-3.0). Forgot it? `git rebase --signoff main`, then force-push your
branch.

## Code rules

The lint rules live in [eslint.config.mjs](eslint.config.mjs). In short:

- **Complexity:** at most 15 per function, blocks nested at most 3 deep, at most 5 parameters (pass an object instead;
  constructors are exempt because NestJS injects services through them), files of at most 400 lines.
- **No `var`.** Use `const` by default; inside loops declare with `let` (the house style, which is why `prefer-const`
  is off).
- **No `any`**, no unused variables, `===` except against `null`.
- **Names** in full English: `errorMessage`, not `errMsg`. Finite sets of values are enums or `as const` objects, not
  loose strings.
- **Comments** only to say *why* when the code cannot: no comments that repeat the code, no TODOs.
- **React:** no state derived with `useState` + `useEffect`, no `useMemo`/`useCallback` without a measured reason.
- **New dependencies** need a reason in the pull request: what it replaces, why a few lines of our own would not do,
  and that it is maintained.

## What every change needs

- **Tests** for any change in behaviour: `apps/server/test` (Vitest, PGlite in memory, no services to start) or next to
  the module in `apps/web/src`.
- **Database changes** go in `apps/server/src/db/schema.ts`, then `npx drizzle-kit generate --name <what>` in
  `apps/server`. Never edit a migration that is already on `main`.
- **Text in the UI** in both `apps/web/src/i18n/en.ts` and `it.ts`.
- **Docs** in `docs/guide/` when users or admins see the change.
- **A security note** in the pull request when it touches login, permissions, secrets, webhooks, imports or anything
  that reaches SFCC: what an attacker could try and why it does not work.

## Running it

Node.js 22 or later.

```sh
npm ci
npm run lint
npm run typecheck
npm test                         # server
npm test -w @sfcc-arcana/web     # web
npm run dev:server               # API on :7341, needs DATABASE_URL pointing to PostgreSQL
npm run dev:web                  # UI on :7342, proxies /api to :7341
```

## Commit messages

One line that says what changed for someone using or maintaining sfcc-arcana, in the imperative or as a short
description (`Import: keep display names of relabelled preferences`). Add a body when the *why* is not obvious.

## Licence

By contributing you agree that your contribution is licensed under the [GNU AGPL-3.0](LICENSE).
