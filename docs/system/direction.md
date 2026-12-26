# Direction

Who: anyone building the site and the services behind it.
Data: none.
Next id: REQ-DIR-040

These lines say what we build with today. None is a promise to users; the behaviour files hold those. Engineering may change anything not written here, as long as every behaviour still holds. Changing a line on this page comes to the founder with the reason, the cost and the benefit.

## Platform

- **REQ-DIR-001** Google Cloud is the platform. [BE-2]
- **REQ-DIR-002** Every cloud change goes through OpenTofu. [BE-2]
- **REQ-DIR-003** An apply to the production environment needs approval. [BE-2]
- **REQ-DIR-036** Every container image we build to run one of our programs holds only what that program needs when it runs: a slim base, and no build tools, caches or test files. The worker machines' own system image keeps its full base. [IMG1]
- **REQ-DIR-031** Dependencies update through one automated updater: one weekly grouped pull request, merged when its checks pass. [D106]

## Shape

- **REQ-DIR-004** The site is a website and three APIs (public read, user, admin). [BE-2]
- **REQ-DIR-005** Services never call each other; background work goes out as queue messages. [BE-2]
- **REQ-DIR-006** Each service has its own database login with the least access it needs. [BE-2]
- **REQ-DIR-007** The website's server calls only the public API and holds no sign-in tokens. [BE-2]
- **REQ-DIR-008** Nothing on the cluster is reachable from the internet. [BE-2]
- **REQ-DIR-009** Nothing keeps compute running between requests; services scale to zero. This keeps running costs down. [BE-8]

## Data

- **REQ-DIR-010** The database is SurrealDB, hosted by us. [BE-2]
- **REQ-DIR-011** Before production, dev's data is wiped and rebuilt rather than migrated. [BE-2]

## Dates and times

- **REQ-DIR-029** Times are stored and passed as exact UTC moments, and turned into UK time only when shown to a person. [DT-1]
- **REQ-DIR-030** A rule about the London clock (a time of day, evenings) is worked out in one place; everything else reads its result. [DT-1]

## Code

- **REQ-DIR-012** TypeScript throughout: Next.js for the website, NestJS for the APIs, one repository run through Nx. [BE-2]
- **REQ-DIR-013** The API contract files (OpenAPI) are the source of truth for every API. [BE-2]
- **REQ-DIR-014** No framework workarounds: use the standard way or drop the feature. [BE-2]
- **REQ-DIR-032** Every website page and API answer carries a basic set of security headers, set by Helmet in the shared HTTP library for the APIs and by the request proxy for the website. Framework redirects before the proxy hold no page and are left as they are. [HDR-2]
- **REQ-DIR-033** Every website page carries a content security policy naming only the sites its pages use, built from each environment's settings when the server runs. It only reports until the browser tests and the dev behaviour suite run clean. [HDR-3]
- **REQ-DIR-034** The page policy has no report address. The website's browser tests and the dev behaviour suite fail when a page, frame or worker reports a refusal, report-only included. [HDR-4]

## Outside services

- **REQ-DIR-015** Clerk for sign-in. [BE-2]
- **REQ-DIR-016** Bunny for video and audio. [BE-2]
- **REQ-DIR-017** Stripe for donations. [BE-2]
- **REQ-DIR-018** No Apple-only technology. [BE-2]

## Background work

- **REQ-DIR-019** Heavy media work runs on our own machines outside Google Cloud, through Dapr. [BE-2]
- **REQ-DIR-035** Parakeet TDT 0.6B v3 on our Raspberry Pi worker makes every transcript and caption file; neither the video host nor a cloud service transcribes. [PTR1]
- **REQ-DIR-037** A worker machine keeps only the program images it runs: a test's images are removed when the test ends, and after each update the program images it stopped using are removed. Its system images, current and previous, stay. (planned) [IMG1]
- **REQ-DIR-038** In dev, only the always-on Raspberry Pi worker takes media and transcribe jobs by itself; a PC, the PC image run as a virtual machine included, takes none until a developer starts its worker by hand. [CWA-44]

## Website look

- **REQ-DIR-020** One library holds the website's building blocks. Use its pieces first; page-level styling is the last resort. [BE-2]
- **REQ-DIR-039** The website aims for WCAG 2.2 at level AA. [WC1]

## Testing

- **REQ-DIR-021** Tests check behaviour, at the highest level that can see it; few unit tests. [BE-2]
- **REQ-DIR-022** A test gives the same result on a developer's machine and in CI. [BE-2]
- **REQ-DIR-023** Scale tests run only on a developer's machine. [BE-2]
- **REQ-DIR-024** No Safari or Apple-device testing. [BE-2]

## Accepted risks

- **REQ-DIR-025** One database node, in production too. [BE-8]
- **REQ-DIR-026** If the user API's own database login were stolen, it could delete anyone's account. Accepted: last night's backup restores accounts and written stories, but not videos, pictures or sign-ins; an attacker could also read account ids and agreement dates, but no unpublished story's words. [J-2026-12-26e]
- **REQ-DIR-027** A page left open when its account is deleted can still read what is left for up to five minutes; it can write nothing. [BE-7]
- **REQ-DIR-028** The database's own owner login and the backup login are trusted: the owner could remove the database's guards, and the backup reads everything. [BE-7]
