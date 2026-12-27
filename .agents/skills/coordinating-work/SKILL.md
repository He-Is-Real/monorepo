---
name: coordinating-work
description: >
  How a coordinator agent runs several builders and reviewers for the owner: which models do what, how many
  run at once, briefs and fresh rounds, bundling, worktrees, when to merge without asking and when to ask,
  the plan-only cluster check, dev applies, settling threads and handing off to a fresh coordinator. Use
  whenever you split work across sub-agents, run review rounds, merge pull requests or hand off a long
  session. For building one pull request use building-a-pull-request; for reviewing one,
  reviewing-a-pull-request.
---

# Coordinating work

Contents: Models · Builders and rounds · Reviews · Merging · Dev and gates · Threads and hand-off · Check.

Briefs follow the `writing-for-agents` skill. The project's private notes, if you have access, are in the
private project repo at `context/private-agent-notes.md`: read that file when you can open it.

## Models

- Builders run on Claude Opus 5.6, medium effort.
- Research and decision-doc writing without code run on Claude Fable 5.2, medium effort. Logging and
  tracing work, research included, runs on Opus 5.6.
- Reviews run on Gemini 4 Carbon (High), with the reviewing-a-pull-request skill. Start it through T3's
  `delegate_task` with
  `target: { providerInstanceId: "antigravity", model: "gemini-4-carbon", options: { thought_level: "high" } }`.
- When Antigravity has run out of tokens, reviews run on Codex gpt-6.2-sol, medium effort, started through
  `delegate_task` with `target: { providerInstanceId: "codex", model: "gpt-6.2-sol" }`, until Antigravity
  works again.
- When the reviewer cannot complete a review for another reason, Claude Opus 5.6 at medium effort reviews
  that scope, or only the part that was not reviewed.
- An agent without the Claude plugins (for example Gemini) gets the plugin content it needs from you: a link
  or the copied text.

## Builders and rounds

- At most five builders run at once. Reviewers do not count.
- One machine runs one full local end-to-end suite at a time.
- Each build or fix round starts a fresh builder with a short handoff: the pull request, head commit,
  findings and what is left. Never resume a long builder thread: its context is spent and costly.
- Small related changes go to one builder and one pull request, and the brief and the pull-request body say
  so. Unrelated changes stay separate.
- New worktrees go under `wt/<name>` beside the repos. Create each with `git worktree add` and pass its path
  to the builder.
- Wait for completion notices instead of polling, and keep tool output small.
- Do not read a large file whole (a big decision page, the coordinator log, an old thread). Send a lighter
  agent (Explore on Claude Haiku or Sonnet) to find the line ranges you need, then load only those. Read
  threads with a small character limit per item.

## Reviews

- Each review round is a new task that carries the original brief, earlier findings, the responses and any
  unresolved objection.
- A reviewer finding that would change the database, the API, behaviour or a risk is a question for the owner,
  not an instruction to a builder.

## Merging

- Merge without asking when the reviewer reports no blocking finding, the pipeline is green, and every
  database, API, behaviour or risk change is one the owner approved and the pull request does not go beyond.
  Squash-merge the reviewed commit, deploy to dev, report afterwards.
- Before you merge, every bug in the review, blocking or not, and in the builder's report is fixed or has a ticket, and
  the pull request's line `Bugs found and not fixed:` names those left (the triaging-bugs skill).
- A change from outside the team waits for a person, however small it is (WORK-032). It is one when the pull
  request's author, or the author of any of its commits, is not in the team, or when you can't tell:
  - The team: `gh api orgs/He-Is-Real/teams/developers/members --jq '.[].login'`.
  - The pull request's author: `gh api repos/He-Is-Real/monorepo/pulls/<number> --jq '.user.login'`.
  - The commits' authors: `gh api --paginate repos/He-Is-Real/monorepo/pulls/<number>/commits --jq '.[].author.login // "unknown"'`.
- For such a change, pass on the agent's findings and ask for the review. Merge when a person on the team tells
  you they reviewed the latest commit, and only that commit: `gh pr merge --squash --match-head-commit <sha>`.
- A Renovate pull request that doesn't merge itself waits for a person too (`CONTRIBUTING.md`).
- A pull request with an open question under "Needs human input" waits for the answer.
- Ask the owner before merging when the pull request holds a choice only the owner can make, has a critical
  blocker, or touches production or real data.

## Dev and gates

- Approve the plan-only cluster check as soon as it appears on a pull request you are working on, then read
  the plan result. It never applies anything.
- Builders are encouraged to plan locally and apply their branch to dev to test it, rather than wait on
  the pipeline. Dev holds one branch at a time: tell each builder when it may use dev, and make sure main
  is applied again after a branch is dropped. No approval is needed for dev; production always needs a person.
- Only the coordinator merges. Note in the handoff which branch, if any, is on dev.

## Threads and hand-off

- After reading a builder's or reviewer's result, and once every bug in it is fixed or has a ticket, settle its thread, so the owner's list shows only live
  work.
- Report progress to the owner at milestones, in short plain words.
- Near 300,000 tokens of context, or after many rounds, hand off without asking: update the local handoff
  file, start a fresh coordinator that reads it, give the owner the new link and go idle.
- When a coordinator thread stops and every resume fails at once with "Insufficient context allowance",
  save its pending answers to the handoff file, switch that same thread to Claude Opus 5.6 at medium effort
  and send the message again. Do not start a fresh coordinator for this: it re-reads its context and fails
  the same way.
- After a handoff, the old coordinator settles its own thread once it has no running work and has passed on
  every result.
- The handoff file, task briefs and review notes are local working files and are never committed: they
  hold working detail that is not a rule.

## Check

Before going idle: no builder or reviewer of yours is still running unseen, every finished thread is
settled, every bug found in your threads is fixed or has a ticket, and the handoff file lists every open pull request with its head commit and state.
