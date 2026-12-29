# Contributing

Thanks for your interest in He Is Real Today.

## Issues first

**Every pull request must be linked to an issue.** Open an issue describing the problem or idea
first, and wait for a maintainer to agree it's wanted before writing code. Pull requests without a
linked issue will be closed.

Our own tickets are in a private repository, so a check asks for a line you may not have a number for.
Write `No ticket: public issue #<number>` in the description, with your issue's number.

## What happens to your pull request

- Only members of the `@He-Is-Real/developers` team can push to this repository or merge.
- CI workflows on pull requests from outside contributors **do not run until a developer approves
  them**. This is deliberate; there's no need to ping.
- A pull request is merged only after a developer has reviewed it and CI has passed.

## Dependency updates

[Renovate](https://docs.renovatebot.com) (the Mend-hosted GitHub app) keeps dependencies up to
date; its settings are in [`.github/renovate.json5`](.github/renovate.json5). Dependabot no longer
opens version-update PRs. GitHub's Dependabot security alerts stay on, and Renovate reads them.

- **When:** once a week, Monday before 6am London time. Security fixes come straight away.
- **When `main` moves, an open PR is rebased only if it now conflicts.** A newer release of a package in
  it still updates the PR. To rebase one sooner, tick the rebase box in its description.
- **Every update waits seven days** after its release before Renovate offers it, so a bad or
  hijacked release has time to be pulled. pnpm holds every npm package to the same wait, added by hand
  or brought in by another package included, and `pnpm install` fails on a younger one
  (`minimumReleaseAge` in `pnpm-workspace.yaml`).
- **Only a security fix we need skips the wait.** For a security alert on a version we use, Renovate
  opens the PR at once. `pnpm install` fails on it while the fix is younger than seven days, unless
  Renovate has added the exception itself. Add the fix's exact version (`name@1.2.3`), and that of any
  other young package it brings in, to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`, with the
  advisory's id in a comment. Then run `pnpm install` and push to the same PR. Remove the lines once the
  releases are seven days old.
- **When `pnpm install` or `pnpm add` asks to allow a young version, answer no**, unless it is such a
  security fix: yes adds the exception by itself. pnpm can't check the age of a package that comes from Git
  or a file, or that its registry gives no date for.
- **An update Renovate can't date** (the distroless base image's digests on gcr.io) waits under
  "Pending Status Checks" on the Dependency Dashboard until someone ticks it. Docker Hub dates an image
  by its last push.
- **What arrives:** one PR per group, labelled `dependencies`: npm (every minor and patch update),
  OpenTofu providers (all roots and modules), Docker base images, GitHub Actions (still pinned by
  commit SHA), and the vendor CLIs in `mise.toml`. Each of
  OpenTofu, gitleaks and kubeconform gets its own PR that moves every copy of its version
  together (`mise.toml`, the workflows and `.github/actions/tofu`). At most 5 PRs are open at a
  time.
- **Minor and patch updates merge themselves** (squash, through GitHub's auto-merge) once the
  required `main` check passes. A provider update that merges this way is applied to dev by
  `tofu-apply.yml` like any merge.
- **These never merge themselves:** majors; GitHub Actions, which run in workflows that sign in
  to Google (check that the new SHA belongs to the release the comment names: the seven-day wait
  dates a tag by its release, so it can't catch a tag that was moved to other code); OpenTofu itself (read its release notes first);
  gitleaks and kubeconform, whose download checksums in the workflows Renovate can't update
  (the PR says where to paste the new one, and CI fails until you do); and the SurrealDB and
  cloud-sdk images, which wait for approval even for a patch (back up and try dev first:
  [infra/k8s/surrealdb/README.md](infra/k8s/surrealdb/README.md)).
- **Approving a major:** open the **Dependency Dashboard** issue, find the update under
  "Pending Approval" and tick its box. Renovate opens the PR on its next run; review it and merge
  it like any other. nx and NestJS majors each come as one PR for the whole family.
- **Never offered:** Node majors (LTS only, chosen by hand; 24 now) and `@types/node` majors,
  which follow Node; Python after 3.12 for the media images, whose pinned packages are checked
  for 3.12 only; a new Fedora release for the worker machines, whose tag appears before the release
  is stable; Ubuntu after 24.04 for the pinned runners; cloud-sdk after 591, which has no `python3`;
  and majors that Nx or an ESLint plugin doesn't accept yet (TypeScript 7, ESLint 10, webpack-cli 8).
  `.github/renovate.json5` gives each one's reason. A security fix still arrives.

## Security

Please don't open public issues for security problems. Use GitHub's **private vulnerability
reporting** (Security tab → "Report a vulnerability") instead.

Never include real personal data, testimonies, or credentials in issues, pull requests or test
fixtures.
