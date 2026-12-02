---
name: shaping-code
description: >
  The shape rules for code in this repository: a store file per feature folder holds its database queries,
  lint limits on file size and function complexity, which projects may import which, deep modules, and how
  to ask for an exception. Use when planning or writing code (alongside superpowers writing-plans), when a
  file you edit has grown, and when reviewing whether changed code has the right shape. It extends the
  superpowers skills and overrides none of them.
---

# Shaping code

This skill extends the superpowers skills and overrides none of them. When writing-plans says "follow
established patterns", the patterns to follow are the rules below. A file kept over a limit by an
eslint-disable comment is an exception, not an example.

## Rules lint enforces

Lint enforces these rules in every project's `lint` target, locally and in the pipeline. The first two are
in `tools/eslint/shape.mjs` and probed by `tools/scripts/tests/shape-lint.test.mjs`; the `tools` project
lints `tools/scripts` and `tools/eslint`.

- Database queries live in a store file inside the feature folder, for example `moderation.store.ts`
  beside `moderation.controller.ts`. A controller handles the request and calls the store; it holds no
  SurrealDB query (`runQuery`, `db.query`, a transaction) and no SurrealQL text. Good examples:
  `apps/api-user/src/app/stories/stories.store.ts` and `apps/api-admin/src/app/moderation/moderation.store.ts`.
- A production file holds at most 500 lines of code (blank lines and comments not counted), and a
  function has a complexity of at most 15. Tests, their helpers and fixtures (`e2e/`, `integration/`,
  `testing/`) and build output are exempt.
- Apps import only libraries, never another app. Libraries import only libraries. The website
  (`apps/web`) does not import server-only code.

## Deep modules

- Give a module a simple interface over much implementation. The test: imagine deleting the module. If
  the complexity vanishes with it, it was a pass-through; fold it into its caller.
- Do not extract pure functions only to unit-test them. Test the module through its interface, at the
  behaviour level (root `AGENTS.md`, "Tests").
- Add an interface only when two things really sit behind it. One implementation behind an interface is
  a guess about the future.

## Steps

1. Plan new code to these rules from the start.
2. Before pushing, run lint on every project whose files you have grown:
   `pnpm nx run <project>:lint`, or `pnpm nx affected -t lint`.
3. If lint fails on size or complexity, split the code by what its parts do (for example the request
   handling, the store, a calculation that stands alone), not into numbered pieces or a helpers file.

## Exceptions

An exception is kept only where splitting would truly make the code worse. Put the disable comment on
the smallest scope, with the reason after `--`. For example:

```ts
// eslint-disable-next-line complexity -- one switch over all 18 report types; a split hides the mapping
```

The reviewer judges whether the reason holds. A disable without a reason is a finding.

## Check

`pnpm nx affected -t lint` passes, and every disable comment you added has a reason.
