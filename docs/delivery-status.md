# Delivery status

Where the build is, in plain words. **Last updated:** 2026-12-15

Everything here runs on the **dev** test site only, with made-up stories. Nothing reaches the
public until the "Go live" milestone. The old prototype and the Squarespace site keep running until
then.

The milestones come in the order below: the building milestones first, then "Real stories", then
"Go live", then "Emails".

**Key:** ✅ done · 🟡 being built · ⏸ waiting for a decision or a step from Joel · ⚪ not started

## How to edit this file (read before changing it)

This file is for the project owner, who is not technical. Joel asked for it to stay readable
(2026-11-17).

- **Milestones are the `##` headings.** Each has one status in its heading and a one-line
  "what it gives people".
- **Its parts are a checklist under it**, one line each, starting with the status mark.
- **A finished part is a tick and a few words.** Don't add PR links, dates, reasons or details.
- **A part not finished says in one sentence what is left**, and who it waits for if that's Joel.
- **Plain words only.** No code names, file paths, database terms or decision numbers.
- Update it in the same pull request that finishes or starts a part. Change the date at the top.
- How the site behaves (the rules) lives in [product/behaviour/](product/behaviour), one file per area; the
  technical detail lives in the pull requests and git history, not here.

## Milestones at a glance

| Milestone                | Status | What it gives people                                         |
| ------------------------ | ------ | ------------------------------------------------------------ |
| M0 Foundations           | ✅     | The code base, cloud set-up, database, sign-in, first page   |
| M1 Browse and watch      | ✅     | Anyone can read, watch, listen, browse and search stories    |
| M2 Accounts and sharing  | 🟡     | People sign up, agree to the terms and share their own story |
| M3 Moderation            | 🟡     | Staff check every story before it goes public                |
| M4 Donations             | 🟡     | People can give money through Stripe                         |
| M5 Admin dashboard       | ⚪     | One place for admins to run the site                         |
| M6 Community vetting     | ⚪     | Trusted members help check stories                           |
| M7 Background AI         | 🟡     | Transcripts, captions and summaries made automatically       |
| M8 Embeddable widgets    | ⚪     | Stories shown on other websites                              |
| Real stories             | ⚪     | The 24 existing testimonies brought in                       |
| Go live                  | ⚪     | The real heisreal.today site replaces Squarespace            |
| Emails                   | ⚪     | Confirmation and result emails to storytellers               |
| Recording in the browser | 🟡     | Record a video or audio story straight in the browser        |
| Media work               | ⚪     | A "media" staff group for trusted uploaders                  |
| Impact numbers           | ⚪     | Home shows real figures for the work's reach                 |
| Gift Aid                 | ⚪     | UK taxpayers add Gift Aid to their donations                 |
| Forms                    | ⚪     | The contact form asks what kind of request it is             |
| Alerting                 | ⚪     | Joel gets an email when something important stops working    |

## M0 Foundations ✅

- ✅ Code base and automatic checks
- ✅ Automatic security scanning of the code, and checks that keep code files small and simple
- ✅ Google Cloud set-up, all written as code
- ✅ Database
- ✅ Video and picture hosting (Bunny.net)
- ✅ Sign-in (Clerk)
- ✅ First public story page
- ⚪ Error tracking and visitor statistics: left for later on purpose

## M1 Browse and watch ✅

- ✅ Home page
- ✅ Browse and search stories by theme and type
- ✅ Video, audio and written story pages, with related stories
- ✅ Information pages (About, FAQs, Contact, Privacy, Terms and the rest)
- ✅ Cookie notice
- ✅ Pages kept for a short time so repeat visits are faster
- ✅ A set of made-up test stories that can be reset at any time

## M2 Accounts and sharing 🟡

Almost everything is built. One step is left: Joel connects his PC to the video checker.

- ✅ Sign up and sign in with Google or email
- ✅ Agree to the terms, consent and privacy texts, and agree again when they change
- ✅ The terms and consent texts stay folded until opened, then in a short box that scrolls inside itself; what changed shows only when asked
- ✅ A banner tells every visitor when the privacy notice has changed
- ✅ Share a written, video or audio story, with a picture
- ✅ Drafts save on their own, with "Save Draft and Exit"
- ✅ A draft changed in another tab asks to reload; nothing is merged, a video finishing processing doesn't interrupt, and Reload keeps the person's unsaved words to copy or discard
- ✅ A draft that couldn't be saved while offline saves by itself when the connection comes back
- ✅ Save messages say only whether the story is saved, not where it's kept; on any page, closing or reloading with words not yet saved asks first, and they save by themselves when the connection comes back
- ✅ A draft that won't open, or a draft's last changes not yet saved when a new story starts, is said plainly, with Try again
- ✅ Limits on how much and how often people can share, and how big a picture can be (admins can change them)
- ✅ My submissions: see each story's status, edit or delete it
- ✅ Delete my account, with all its stories and files
- ✅ Download my data
- ✅ Download my data links to each story's own page and each uploaded video
- ✅ Favourites (a "Favourites only" switch on browse)
- ✅ NEW badge on stories from the last 7 days
- ✅ Admin pages for limits, themes and the legal texts
- ✅ Nightly clean-up of abandoned drafts and leftover files
- ✅ Videos and audio checked automatically once Bunny has processed them
- ✅ An audio story becomes a video of its picture
- ✅ A video's thumbnail is cropped to the video's shape, or picked from a moment in the video
- ✅ Pictures of any size, even tiny pixel art (enlarged with crisp edges)
- ✅ Every date and time on the site is shown in UK time, for everyone
- ⏸ Joel connects his PC to the video checker (it then renews its own sign-in while it runs; after
  more than a day switched off, Joel connects it again)
- ✅ Videos left waiting more than a month while no video checker was on can be sent again with one command
- ✅ Accounts that never agree to the terms are deleted after 30 days

## M3 Moderation 🟡

Kept basic for now. Joel will decide later how stories are shared out between moderators.

- ✅ Plain error messages ("Something went wrong. Please try again later.")
- ✅ Staff roles: User, Moderator and Admin, with a Staff page for Admins
- ✅ One "Admin" link in the site's menu, opening an admin page to choose from
- ✅ Moderators' list of every story that isn't public: tabs with counts, search, sort, the same format and theme filters as browse, long waits in orange and red
- ✅ Admin and moderation pages centred
- ✅ Review page showing a story as the public will see it, with its history
- ✅ Approve, send back with a note, reject, take down and put back
- ✅ Take-down button on a published story's own page
- ✅ Rejections and take-downs can be overturned: approve, send back, reject, or put back in the waiting list
- ✅ Admins can delete any story
- ✅ Stories have clear states, and Edit replaces Withdraw
- ✅ Old rejected and abandoned stories are deleted automatically
- ✅ Block list for email and internet addresses
- ✅ Admins block a story's sender from its review page; the history shows which staff member did what
- ✅ Each block can carry a short note on why, which any Admin can fill in or change later
- ✅ Share flow tidy: drag and drop, file names, "attached" ticks, clearer preview button
- ✅ A deleted story's pictures go straight away
- ✅ A video that can't be used is sent back to its owner straight away to replace
- ✅ Bunny keeps each video's original upload, for later social media use
- ✅ Logs in one standard format
- ✅ Detailed logs from the services, the media worker and the website, with a guide to reading them and a reference under every error message
- ✅ Logs also go to Axiom, ready to read and count there
- ✅ Anything the system tries again stops after three tries, then the nightly clean-up picks it up or an error is logged
- ✅ A quiet "You're offline." line at the bottom of every page while the device has no connection
- ✅ An error is logged when a player on a page someone left stays more than a second, or starts again
- ✅ An error is logged when the browser recorder can't start, with the browser's reason and whether a camera and microphone were found, never their names
- ✅ Each request's timeline (where the time went) in Axiom, from its reference, and a table of how fast every part of the services answers
- ✅ One timeline for a whole page visit, and for a video from upload to finished file
- ✅ Axiom's log storage is managed with the rest of our setup, and agents can read logs there
- 🟡 Axiom dashboards for service health, background jobs and how the site is used are built and live on dev; the signed-in against anonymous page count fills once the website is next deployed, and the media job charts once media jobs reach the logs
- ✅ Website page records give each page's kind, result and time
- ✅ A video's picture is added when the story is sent, with no background picture jobs
- ✅ "Attached" confirmation when coming back from another tab or device kept as it is
- ✅ Every drop-down on the site uses the same styled list, in every browser
- ✅ Text boxes, panels, menus and buttons come from one shared set, so pages don't restyle them
- ✅ The site's colours live in the shared set, named by meaning, with one red for delete buttons everywhere
- ✅ Stories page search and filters take less room: a column beside the stories from small laptops up, a Filters button on portrait tablets and phones, sort as round choice buttons
- ✅ Stories page on wide screens: three story columns centred like Home's, the filters beside them
- ✅ Stories page "Favourites only" switch there from the start, so the filters never jump
- ✅ Choose several themes at once on the Stories page and the moderators' list: only stories with all of them show
- ✅ One look each for chips, labels, "Are you sure?" steps, delete boxes, check boxes, tabs, switches, open/close sections and text boxes
- ✅ One look for buttons and links that look like buttons
- ✅ One look for notices
- ✅ One look for pop-up panels, FAQ questions kept as they are, matching ticks and keyboard outlines, one field label
- ✅ One look each for headings, text and links, with a check that keeps pages from restyling them
- ✅ Every icon is one of the site's own line icons, never an emoji, with a check that keeps emoji out
- ✅ Every page is checked automatically against the WCAG 2.2 AA accessibility standard, in light and dark, signed in and as staff too
- ✅ An Accessibility page, linked from the footer, says what the site aims for, what doesn't meet it yet and how to tell us
- ⚪ Final docs
- ⚪ Two-step sign-in for staff: deferred until we're happy to pay for it

## M4 Donations 🟡

- ✅ Donate page with one-off and monthly giving (Stripe test mode)
- ✅ My profile links monthly donors to Stripe to change or stop their gift

## M5 Admin dashboard ⚪

- ⚪ The dashboard itself (three admin pages already exist from M2)
- ⚪ Background jobs view (parked by Joel until now)

## M6 Community vetting ⚪

## M7 Background AI 🟡

- ⚪ Runs on Joel's machine, later church hardware, not Google Cloud
- ✅ Rules that turn the Raspberry Pi's speech-to-text into a readable, timed transcript
- ✅ Transcribing each video or audio story when it is sent for review, on the Raspberry Pi, with captions on the video and the transcript saved; tried on dev
- 🟡 Captions are saved with the story and shown on the video only while the story is published, put right every night; built, left: trying it on dev and giving Joel the timings
- 🟡 Automatic tests on the dev site can act as a moderator or an admin with nobody clicking, and check the captions after every update; built, left: putting it live on dev
- ✅ Site search finds a published story by the words of its transcript
- ✅ "Download my data" includes each file's transcript
- ✅ The "Transcript" button beside Share on a story page, opening the timed paragraphs beside or under the player
- 🟡 The worker machines' own system, for PCs and the Raspberry Pi, is built: it keeps its clock right, restarts itself if it hangs, lets nothing in and updates itself, and ready-made files to put it on a Pi's card or a PC are published with each update; the first Pi runs it, but its updates download and never take effect, so it restarts every 15 minutes on the old version; the fix is built, and the Pi needs one command typed at it, or its card written again, to take it; a machine now names itself, shows its key on its screen and signs itself in once Joel adds its one line; both carry the media worker, which only the Pi starts by itself, and each removes the program images it no longer uses after every update; left: adding the Pi's line and remote access, and removing a test's program images as soon as the test ends (today they go at the next restart); trying it on a PC is paused
- 🟡 A developer or an agent working for Joel can open a shell on a worker machine through Cloudflare, with a pass that lasts 10 minutes, and every command typed is recorded; built; Cloudflare's free Zero Trust plan and its key are in place (10 December 2026), waiting for the machines to sign in

## M8 Embeddable widgets ⚪

## Real stories ⚪

Bring in the 24 existing testimonies. Before that:

- ⚪ The consent, terms and privacy texts, including the privacy notice's line on browser recordings, are checked and published for real
- ⚪ Video, audio and picture links expire within about an hour, and deleting an account cuts them
  off ("Download my data" keeps its 7-day links)
- ⚪ The temporary database build is replaced by the official release
- ⚪ The automatic planning account stops reading dev's logs
- ✅ Other websites can't show our pages inside a frame, and every answer carries the basic browser safety settings
- 🟡 The website's list of allowed outside sites only reports for now; the tests now fail on anything it would block, and it starts blocking once they run clean on dev
- ⚪ The manual tests on real phones and a computer are run, including the browser recorder's

## Go live ⚪

- ✅ UK-only settings for the whole Google organisation
- ✅ Limits on how often one visitor can ask the site and its services
- ✅ Someone over a limit on our services is turned away before anything they sent is read; our logs note it at most once a minute, never with their address
- ✅ The website's own limits log the same way: at most once a minute per visitor, never with their address
- ✅ The door worker machines sign in through is limited too, and can be closed quickly if it is flooded
- ✅ The notices the sign-in service and the video host send us are limited too, far above any real burst
- ⚪ The heisreal.today domain and the real sign-in service
- ⚪ Cloudflare's "Always Use HTTPS" turned on for the domain, so every visit uses a secure connection
- ⚪ Stripe switched from test mode to real payments (after a Stripe tool fix)
- ⚪ Church hardware secured before it holds real data
- 🟡 Worker machines keep their clocks right: their system sets the clock from the internet at every start; left: the machines running it at the church
- ⚪ A banner on the next visit when the privacy notice changes in a way that matters
- ⏸ The privacy notice and consent texts say what the logs hold: which pages an address opened, and
  the words of a failed story save; waiting for Joel to write them
- ⏸ The privacy notice says logs are not removed when an account is deleted and age out after 30
  days; waiting for Joel to write it
- ⏸ Ask the lawyer whether "logs age out within 30 days" is enough when someone asks us to erase
  their story words from the logs; waiting for Joel
- ⏸ The privacy page's cookie list says `__client_uat` is also used to count signed-in page views;
  waiting for Joel to write the line
- ⏸ Ask the lawyer whether using the sign-in cookie to count signed-in page views needs that line or
  more; waiting for Joel
- ⚪ Decide the spam and safety checks on sharing: a check that a person is not a robot on the share
  form, a verified email before the first story, and virus scanning of uploads
- ⚪ The video host on the real site keeps browser recordings at 1080p
- ⚪ Moving off Squarespace

## Emails ⚪

- ⚪ Submission confirmations, moderation results and the draft-deletion reminder. Public sharing
  doesn't open until these work.

## Recording in the browser 🟡

- ✅ Record video or audio on the share page, on a phone or a computer, then upload it like a file
- ✅ The privacy notice says a recording stays on the device until it is used
- ✅ On a computer, choose which camera and microphone to record with
- ✅ The camera app button shows on phones and tablets only; a blocked camera says how to allow it again
- ✅ A missing camera or microphone is named on its own, and the page says why the browser asked nothing
- ✅ Recording after uploading a file keeps that file until "Use and upload this file", also after a reload; Continue waits for the recording's upload
- ⚪ A phone signs in from the computer's QR code to record there

## Media work ⚪

- ⚪ Trusted uploaders become a "media" staff group, with their own upload limits
- ⚪ Revisit: should sharing links show the story's own picture instead of the site's brand picture?

## Impact numbers ⚪

- ⚪ Home's impact figures, built properly with real figures

## Gift Aid ⚪

- ⚪ Donations offer Gift Aid; the charity is now registered

## Forms ⚪

- ⚪ The contact form offers a choice of request type, for example "support needed" or "deletion
  request"

## Alerting ⚪

- ⚪ An email when the database has been down for over 15 minutes
- ⚪ An email when no backup has been made for 26 hours
- ⚪ An email when a worker machine goes silent, or work waits too long; comes with the workers
- ⚪ An email when a worker machine's certificate may have been copied; comes with the workers

## Known issues

- **Temporary database build:** dev runs a patched database so it accepts Clerk's sign-in. It
  must be replaced by the official release before any real data.
- **Database restarts:** dev's database runs on cheap servers that Google can restart. The site
  shows a calm "restarting, try again in about 2 minutes" message.
- **Stripe's monthly-gift portal** can't yet be set up in code. Must be fixed before real
  payments.
- **Dev servers sit in one London zone** until the Google billing account is upgraded.
- **Old encrypted copies of our cloud set-up:** two are left and expire on their own around 7
  December 2026; check then that they're gone.
- **Automatic dependency updates stopped on 13 November.** The settings are fine and run
  cleanly by hand, but the hosted update service has not run on our code since; waits for Joel to
  check its page on Mend's website. Security alerts found since then are fixed by hand.
- **Before anything is posted to social media**, Joel decides how a deleted story is taken down
  from our own channels. Nothing posts yet.
