# Delivery status

Where the build is, in plain words.

Everything here runs on the **dev** test site only, with made-up stories. Nothing reaches the
public until "Go live". The old prototype and the Squarespace site keep running until then.

Each line is an **EPIC**: a group of tickets that together give people one thing. The building work
comes first, then "Real stories", then "Go live", then "Emails".

**Tickets done** is the share of an EPIC's tickets that are finished. It counts tickets, not effort, so
it can fall when tickets are added. "Last check" means every ticket is finished and someone still has to
look at the result.

<!-- delivery-status:start -->
<!-- prettier-ignore-start -->

| EPIC | Status | Tickets done | What it gives people |
| --- | --- | --- | --- |
| Foundations | ✅ Done | 100% | The code base, cloud set-up, database, sign-in, first page |
| Browse and watch | ✅ Done | 100% | Anyone can read, watch, listen, browse and search stories |
| Accounts and sharing | 🟡 Being built | 96% | People sign up, agree to the terms and share their own story |
| Moderation | 🟡 Being built | 96% | Staff check every story before it goes public |
| Donations | 🟡 Being built | 66% | People can give money through Stripe |
| Admin dashboard | ⚪ Not started | 0% | One place for admins to run the site |
| Community vetting | ⚪ Not started | 0% | Trusted members help check stories |
| Background AI | 🟡 Being built | 75% | Transcripts, captions and summaries made automatically |
| Embeddable widgets | ⚪ Not started | 0% | Stories shown on other websites |
| Real stories | 🟡 Being built | 14% | The 24 existing testimonies brought in |
| Go live | 🟡 Being built | 30% | The real heisreal.today site replaces Squarespace |
| Emails | ⚪ Not started | 0% | Confirmation and result emails to storytellers |
| Recording in the browser | 🟡 Being built | 85% | Record a video or audio story straight in the browser |
| Media work | ⚪ Not started | 0% | A "media" staff group for trusted uploaders |
| Impact numbers | ⚪ Not started | 0% | Home shows real figures for the work's reach |
| Gift Aid | ⚪ Not started | 0% | UK taxpayers add Gift Aid to their donations |
| Forms | ⚪ Not started | 0% | The contact form asks what kind of request it is |

<!-- prettier-ignore-end -->
<!-- delivery-status:end -->

## How this page is updated

A script writes the table; never edit it by hand. Run `pnpm delivery-status` on your branch and commit the
page with your change. `tools/scripts/delivery-status.mjs` says what it counts.

- A name or sentence in the table comes from the EPIC in the private `project` repository. Change it there.
- The table shows only EPICs with the `feature` label. Upkeep and security EPICs stay in `project`.
- How the site behaves is in [product/behaviour/](product/behaviour), one file per area.
