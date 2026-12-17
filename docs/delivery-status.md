# Delivery status

Where the build is, in plain words.

Everything here runs on the **dev** test site only, with made-up stories. Nothing reaches the
public until "Go live". The old prototype and the Squarespace site keep running until then.

Each bold line is an **EPIC**: a group of tickets that together give people one thing. The building work
comes first, then "Real stories", then "Go live", then "Emails".

**Tickets done** is the share of an EPIC's tickets that are finished. It counts tickets, not effort, so
it can fall when tickets are added. "Last check" means every ticket is finished and someone still has to
look at the result.

The rows under an EPIC are what is still to do. "Behind the scenes" counts work visitors don't see, such as
security and upkeep.

<!-- delivery-status:start -->
<!-- prettier-ignore-start -->

| EPIC | Status | Tickets done | What it gives people |
| --- | --- | --- | --- |
| **Foundations** | ✅ Done | 100% | The code base, cloud set-up, database, sign-in, first page |
| **Browse and watch** | ✅ Done | 100% | Anyone can read, watch, listen, browse and search stories |
| **Accounts and sharing** | 🟡 Being built | 96% | People sign up, agree to the terms and share their own story |
| &emsp;Joel connects his PC to the video checker | To do | | |
| **Moderation** | 🟡 Being built | 96% | Staff check every story before it goes public |
| &emsp;_1 behind the scenes_ | To do | | |
| **Donations** | 🟡 Being built | 66% | People can give money through Stripe |
| &emsp;_1 behind the scenes_ | To do | | |
| **Admin dashboard** | ⚪ Not started | 0% | One place for admins to run the site |
| &emsp;The admin dashboard | To do | | |
| &emsp;A view of background jobs for admins | To do | | |
| **Community vetting** | ⚪ Not started | 0% | Trusted members help check stories |
| **Background AI** | 🟡 Being built | 87% | Transcripts, captions and summaries made automatically |
| &emsp;Run the AI work on Joel’s machine, later on church hardware | To do | | |
| **Embeddable widgets** | ⚪ Not started | 0% | Stories shown on other websites |
| **Real stories** | 🟡 Being built | 14% | The 24 existing testimonies brought in |
| &emsp;Check and publish the real consent, terms and privacy texts | To do | | |
| &emsp;_and 5 more behind the scenes_ | To do | | |
| **Go live** | 🟡 Being built | 30% | The real heisreal.today site replaces Squarespace |
| &emsp;Connect the heisreal.today domain and the real sign-in service | To do | | |
| &emsp;Switch Stripe from test mode to real payments | To do | | |
| &emsp;A banner when the privacy notice changes in a way that matters | To do | | |
| &emsp;The privacy texts say what our logs hold | To do | | |
| &emsp;The privacy notice says our logs are kept for 30 days | To do | | |
| &emsp;Ask the lawyer how someone's story words are erased from our logs | To do | | |
| &emsp;The privacy page lists the sign-in cookie we use to count page views | To do | | |
| &emsp;Ask the lawyer whether we may count page views with the sign-in cookie | To do | | |
| &emsp;Browser recordings stay in full HD (1080p) on the real site | To do | | |
| &emsp;Move off Squarespace | To do | | |
| &emsp;_and 4 more behind the scenes_ | To do | | |
| **Emails** | ⚪ Not started | 0% | Confirmation and result emails to storytellers |
| &emsp;Confirmation, result and draft-deletion emails | To do | | |
| **Recording in the browser** | 🟡 Being built | 85% | Record a video or audio story straight in the browser |
| &emsp;A phone signs in from the computer’s QR code to record | To do | | |
| **Media work** | ⚪ Not started | 0% | A "media" staff group for trusted uploaders |
| &emsp;A “media” staff group for trusted uploaders | To do | | |
| &emsp;Decide which picture a shared story link shows | To do | | |
| **Impact numbers** | ⚪ Not started | 0% | Home shows real figures for the work's reach |
| &emsp;Home’s impact figures, with real numbers | To do | | |
| **Gift Aid** | ⚪ Not started | 0% | UK taxpayers add Gift Aid to their donations |
| &emsp;Donations offer Gift Aid | To do | | |
| **Forms** | ⚪ Not started | 0% | The contact form asks what kind of request it is |
| &emsp;The contact form offers a choice of request type | To do | | |

<!-- prettier-ignore-end -->
<!-- delivery-status:end -->

## How this page is updated

A script writes the table; never edit it by hand. Run `pnpm delivery-status` on your branch and commit the
page with your change. `tools/scripts/delivery-status.mjs` says what it counts.

- Names and sentences in the table come from the EPICs and tickets in the private `project` repository. Change
  them there.
- **The title of a `feature` ticket in a `feature` EPIC is public.** Write it in plain words for the project
  owner, with nothing private. Give a ticket whose title must not show the `security` or `bug` label before this
  page is next committed: afterwards the title stays in the public history.
- The table shows only EPICs with the `feature` label. Upkeep and security EPICs stay in `project`.
- How the site behaves is in [product/behaviour/](product/behaviour), one file per area.
