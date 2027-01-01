# Principles

Who: anyone deciding how the site, its services or its tools are built or run.
Data: none.
Next id: PRIN-18

He Is Real Today is a faith-based website where everyday people share real stories of God in their lives, and anyone searching for answers about faith can read, watch and listen to them freely. It serves two audiences at once: people who want to share a story, and people who want to find one. It belongs to no denomination and is run by a registered charity in the UK.

Each opinion below is a position the project holds. A behaviour line, a direction line or a recommendation that goes against one comes to the owner first.

## Contents

- PRIN-01 No preaching, no pressure
- PRIN-02 Built to be found
- PRIN-03 No Apple-only technology
- PRIN-04 Adults only
- PRIN-05 No featured stories
- PRIN-06 Data in the UK
- PRIN-07 Stay on Google Cloud
- PRIN-08 OpenTofu, never Terraform
- PRIN-09 The repo and its pipeline logs are public
- PRIN-10 No Safari testing
- PRIN-11 No framework workarounds
- PRIN-12 Weigh cost against benefit, prefer simple
- PRIN-13 No edge-case rabbit holes
- PRIN-14 No guards against harming your own browser
- PRIN-15 Every public endpoint limits each caller
- PRIN-16 Review the code before its description
- PRIN-17 The owner decides risks

## PRIN-01 No preaching, no pressure

Everything the site says is warm, open, accessible and honest. It never preaches, argues or presses anyone to believe or do anything.
Why: some people arrive curious, others searching for answers and on high guard. Christianity is by invitation, not by manipulation.
Applies: page text, emails, messages to people whose story is sent back or rejected, error messages and prompts.

## PRIN-02 Built to be found

Public pages are built so that search engines can read and list them: each page's words and title come from the server, not only after scripts run in the browser.
Why: most people find the site by searching questions such as "Is God real?".
Applies: every public page, how pages are rendered, page titles and descriptions.
Except: pages kept out of search engines on purpose, such as the dev site and the "not found" page.

## PRIN-03 No Apple-only technology

Never use technology that works only with Apple: no Sign in with Apple, no Apple-only services or programming interfaces.
Why: the site does not push people further into one company's products.
Applies: every choice of vendor, sign-in, payment, video player and app.
Except: Apple Pay through a payment provider already in use, and open standards that Apple also supports.
[PL-Q4]

## PRIN-04 Adults only

The site is for people aged 18 or over. Signing up and sending a story need an "I am 18 or over" confirmation; there is no parental-consent route and no date of birth is stored.
Why: the site is not for use by children.
Applies: sign-up, story sending, legal texts and any new feature for people.
[PL-MARKS]

## PRIN-05 No featured stories

Never feature, pin, spotlight or rank one person's story above the others. Pages show the newest stories, or another selection that nobody curates.
Why: every story matters equally; choosing one is unfair to everyone else.
Applies: the home page, every list, admin controls and mock-ups.
[PL-MARKS]

## PRIN-06 Data in the UK

Data is stored in the UK (Google Cloud London, Bunny's UK storage). Every location, region and replication setting is written out in OpenTofu, never left as a default.
Why: stories are special-category personal data of people in the UK.
Applies: every new cloud resource and every new vendor. In dev a location check warns; outside dev it blocks.
Except: when a vendor offers no UK location, use the nearest EU one, record it as a decision, declare it in OpenTofu and list it in the privacy notice. The AI check is a recorded exception: it sends story words through OpenRouter to TypeSafe AI, both United States companies, under standard contractual clauses and the UK Addendum.
[PL-MARKS]

## PRIN-07 Stay on Google Cloud

Infrastructure runs on Google Cloud, and new services use a Google-managed option first. Web hosting on Vercel or Cloudflare Pages is ruled out.
Why: one cloud to run, pay for and secure.
Applies: every new piece of infrastructure.
Except: the outside vendors chosen on purpose (sign-in, media, DNS, payments, email, logs), and workers on our own machines.
[PL-MARKS]

## PRIN-08 OpenTofu, never Terraform

Every infrastructure root uses OpenTofu. Never propose Terraform or a Terraform-only feature.
Why: the infrastructure tool must stay open source.
Applies: all infrastructure code, pipelines and proofs of concept.
[PL-MARKS]

## PRIN-09 The repo and its pipeline logs are public

The code repo stays public and its pipelines stay on GitHub Actions. Never propose a private repo, private logs or another pipeline service; keep secrets out of the logs instead.
Why: openness is accepted; the protection is that nothing secret is ever printed.
Applies: pipelines, logging in pipelines, secret handling.
[PL-MARKS]

## PRIN-10 No Safari testing

Never test in Safari or WebKit, or on macOS or iOS, by machine or by hand. Chromium across the device list is the bar.
Why: a trial found no Safari-only fault, cost time on every web pull request and cannot copy a real iPhone.
Applies: test plans, pipelines, review findings and release checks.
[PL-MARKS]

## PRIN-11 No framework workarounds

Never patch or wrap a framework or its server to get a behaviour it does not offer. Offer the standard options, or dropping the feature, and recommend the standard one.
Why: workarounds add hidden upkeep and break on upgrades.
Applies: Next.js, NestJS, SurrealDB client code and build tools.
[PL-MARKS]

## PRIN-12 Weigh cost against benefit, prefer simple

Every recommendation states what the option costs in code, tests, rules and review rounds, and what it really gains. The simpler option is the default.
Why: options nobody needed have grown a change tenfold.
Applies: decision docs, pull-request assumptions, review findings.
Except: when a case can be handled properly at low cost, handle it properly.
[PL-MARKS]

## PRIN-13 No edge-case rabbit holes

When a rare edge case appears, stop and report it with a simple recommendation. Do not build for it first.
Why: a rare gap costs less than complex code and extra review rounds.
Applies: builders, reviewers and decision docs.
[PL-MARKS]

## PRIN-14 No guards against harming your own browser

Never build or test limits for a file a person crafted that can only hurt their own browser tab.
Why: nobody loads a hostile file on their own device; the code and review rounds buy nothing.
Applies: browser-side processing before upload, and review findings about it.
Except: anything that reaches our servers, Bunny, a worker, other people or stored data is still guarded.
[PL-MARKS]

## PRIN-15 Every public endpoint limits each caller

Every route anyone on the internet can reach limits how often each caller may use it.
Why: one unlimited route lets one caller run up the cloud bill and flood the logs.
Applies: every website page, API, service and route open to the internet, new ones included.
[WES-5]

## PRIN-16 Review the code before its description

A reviewer reads the ticket and the code, and notes its findings, before it reads the description. The description is a list of claims to check, never proof that the code is right.
Why: AI reviewers miss more security holes in [code described as safe](https://arxiv.org/abs/2603.18740), and agents' descriptions sometimes [claim changes that aren't there](https://arxiv.org/abs/2601.04886).
Applies: every pull-request review, by any agent or tool.
[PD4]

## PRIN-17 The owner decides risks

Every addition to the risk register, every change that accepts a risk, and every change to an accepted risk's words, scores or review merges only once the owner has approved it. No agent decides how a risk is handled.
Why: an agent that records a risk can leave a bug unfixed; only the owner decides what stays broken or at risk.
Applies: the risk register, accepted bugs and risks, and every agent that builds, reviews or coordinates.
[RR13]
