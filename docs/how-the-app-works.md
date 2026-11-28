# How the app works

The rules for how the He Is Real Today site behaves, by area, in plain words: who can do what,
the limits, and what we keep and delete. Progress (what is built and what is next) is in
[delivery-status.md](delivery-status.md).

- These are the rules **in force**. Rules that were later replaced are left out; git history and
  the `project` repo's decision documents keep them.
- Where a rule here differs from the `project` repo's plan or older documents, **this file wins**.
- **Joel owns these rules** (AGENTS.md: data structure, API and behaviour). Nobody changes or adds
  a rule without Joel's decision. Record the change here in the same pull request that builds it.
- Each rule marks whether it is **built** (on the dev site) or **planned** (a later milestone).
  Rules without a mark are built.
- The bracketed codes, like (D71), point to the decision record in the `project` repo
  (`context/research/*.html`), for anyone who needs the reasoning.

**Last updated:** 2026-11-27

## Needs Joel to confirm

Sources disagree on these, or it isn't clear the decision still stands. Until Joel answers, the
code does what it does today; nobody should build on either reading.

1. **Recording in the browser.** The M2 decisions (2026-10-25) say people can record video or
   audio in the browser as well as upload a file; the delivery plan calls recording a future
   idea, and nothing records today. Is in-browser recording still wanted, and when?
2. **A notice when the privacy notice changes.** Plan 4e (8b) says changes that matter are
   announced with a banner on the next visit (and later by email). Only the testimony-consent
   banner is built. Is a privacy-notice banner wanted before Go live?
3. **Stripe's embedded Checkout.** The donate-button decision (2026-10-30) said Stripe's embedded
   Checkout would replace the Buy Buttons in M4. Is that still the M4 plan?
4. **Trusted submitters' hourly limit.** D94 says trusted submitters keep the hourly upload
   limit "but raised"; today they keep the same 10 an hour. Should it be higher, and how much?
5. **Spam and safety checks on sharing.** The security review plans a CAPTCHA on the share
   form, a verified email before the first story, and virus scanning of uploads. None of these
   is in a later decision or built. Are they still planned, and for which milestone?

The rules for accounts and sign-in, consent, privacy and terms, my profile (edit and delete) and
favourites are in `docs/product/behaviour/`: `accounts.md`, `consent.md`, `profile.md` and
`favourites.md`.

## Browse and themes

- **Only approved stories are ever public.**
- **Home** shows the 3 newest stories ("Recently shared") and a row of highlighted themes per
  category. **No story is ever featured or pinned:** it would be unfair to everyone else. (A4)
- **No story counts anywhere:** no totals and no counts per theme. (D62) No made-up figures:
  the impact numbers on home stay hidden until real ones exist.
- **NEW badge:** a story is "new" for 7 days after it is published. Nothing is stored per person;
  there is no personalised home or "New for you". (D72) On a written card without a picture too
  narrow for the badge beside the heart (narrow columns with large text), the card's top line
  moves below the heart and the card grows a little (Joel, 2026-11-08).
- **Browse** has search, sort, format and theme filters: one format at a time, and themes stacked
  (Joel 2026-11-21, BS-6 B). Each theme turns on and off on its own and shows ✓ when chosen; a
  story shows only if it has **every** chosen theme. A "Clear themes" link appears once any theme
  is chosen. The address repeats `theme` once per theme (`/stories?theme=a&theme=b`); the order
  doesn't matter, a repeat counts once, and an old single-theme link still works. A theme that
  doesn't exist (deleted, or never was) filters nothing; the other chosen themes still do. At most
  10 themes at once (the API refuses more). With 10 chosen, another stays unchosen and a short
  note near the themes says "You can choose up to 10 themes.", read out by screen readers; it goes
  once a theme is taken off (Joel 2026-11-21). The moderators' list does the same. The moderators' list
  filters by format and theme the same way, through the same shared definition, so changing one
  changes both (revised OQ-2, Joel 2026-11-19; Joel 2026-11-21, BS-7). Cards are laid out in balanced columns
  at each picture's own shape (limited between tall 9:16 and wide 2:1) and never move once shown.
  More stories load on their own as the reader nears the end, to the end of the list, with an end
  message. Without JavaScript there is a link to the next page. (D55)
- **Browse's filters take little room (BS-1 C, Joel 2026-11-20: "for compact search implement
  option C").** From 1024 px wide screens (small laptops, landscape tablets and up; Joel
  2026-11-21, BS-5 B), "Favourites only", sort, format and every theme are a column on the left,
  and only the search box sits above the stories. The column shows on screens at least 1024 px
  wide (64rem) whose page content is at least 50rem wide (Joel 2026-11-21: 57rem hid the
  column at the browser's "Large" text size), so with "Very large" or doubled text the Filters
  button below is used instead. Beside the column the stories take 2 columns until about 1200 px
  screens (the page's content 70rem wide), then 3, a little narrower than without the column.
  Wider screens (Joel 2026-11-21, BS-8 B: "Option B"): from about 1480 px (the page's content
  87.5rem) the filters column and 3 story columns as wide as Home's content are centred together,
  the heading lined up with the filters; from about 1760 px (105rem) the story list (search box
  and 3 columns) is as wide as Home's content and centred on the screen like every other page, the
  heading lined up with it, and the filters column sits to its left, outside the site's width.
  The thresholds are in rem, so larger text keeps the narrower layouts. On
  portrait tablets and phones (below 1024 px) a "Filters" button beside the search box, with a
  count of what's on, opens the same filters in a panel (a sheet from the bottom on phones) with
  "Clear all" and "Show stories"; each choice applies at once, Escape closes it and the focus goes
  back to the button. What's chosen (each theme, format, a sort other than the usual one,
  Favourites only) shows under the search box as chips, each removed with one tap, plus "Clear all", which
  keeps the search. The search box has a magnifier button inside it; Enter searches too (BS-2 A,
  the recommendation, as Joel didn't answer). Sort is radio buttons, as on the moderators' list
  (Joel, 2026-11-20: "can we set sort to be radio buttons for sorting on the public search instead
  of pills in the same way as the moderator view?"). Everything stays in the address. Without
  JavaScript the filters show above the stories at every width, with their own "Show stories"
  button. The moderators' list keeps its own layout and shares the search box and the sort's radio
  buttons (BS-4 B, the recommendation).
- **Story grids** (browse, with or without Favourites only): 3 columns from 1024 px wide, 2 from 640 px, 1
  below, whatever the text size (Joel, 2026-11-07/08). The column count follows the screen's width
  only; larger text makes the cards narrower, never fewer columns. One exception: beside browse's
  filters column, 2 columns until about 1200 px screens (Joel 2026-11-21, BS-5 B).
- **Search looks at published stories only.** Its "best match" order compares each story only
  with the other published stories, so drafts and unpublished stories can never change a score,
  the order or where "load more" carries on. The database keeps the published stories' words in
  their own search table and updates it in the same step as a story is published or stops being
  published. (Search option A, Joel 2026-11-06)
- **Search also matches theme names.** A story's search words are its title, description,
  written text and the current names of its themes, all counting equally (category names
  aren't included). Renaming or deleting a theme updates the stories that carry it straight
  away. (Joel, 2026-11-06)
- **Themes** are grouped in categories that admins manage. One category, "Other", is fixed: it
  can't be renamed or deleted and takes the themes of a deleted category. A theme with no
  published stories is hidden unless it is highlighted. (D130, D63)
- Cards of video and audio stories play in place when pressed, one at a time on the page. Nothing
  ever plays on its own.
- A **story page** shows the player, picture or text, and 3 related stories (shared themes first,
  then newest). Long written stories show about the first 600 characters with "Continue reading",
  unless that would hide fewer than 100 characters. (A1)
- If a story's title changes, its old address takes the visitor to the new one. The move happens
  in the page, not as a "moved permanently" (301) answer. (D30; PC-1 A, Joel 2026-11-21)
- A withdrawn, erased or unknown story, or a legal-text version that doesn't exist, shows the
  usual "not found" page, which tells search engines not to index it ("noindex"). The server
  answers "OK" (200), not "not found" (404): Next.js sends a page's start before the page has
  checked anything. (PC-1 A, Joel 2026-11-21)
- A page that fails to build (most likely the public API being down) shows "Something went wrong.
  Please try again later."; a page that crashes in the browser shows "This page stopped working.
  Reloading it usually fixes this." (LG-13c). That error page also tells search engines not to
  index it, and also answers "OK" (200), for the same reason. (PC-3 A, Joel 2026-11-22)
- Sharing links use the site's brand picture, not the story's.
- Video, audio and pictures load only through signed links that expire (6 to 7 hours on dev).
  (D52, D64)
- **The public API may answer up to 30 seconds late.** The public API keeps recent answers
  in memory for 30 seconds, so a story that is taken down to edit, deleted or hidden, or a new or edited one,
  can take up to 30 seconds to disappear or appear on a story page. Browsers and any future CDN may
  keep an answer only for the part of the 30 seconds it has left. Nothing personal is kept this way.
  (R13, Joel 2026-11-05; 30 seconds, was a minute, PC-2 B, Joel 2026-11-21)
- **The website keeps finished public pages for a set time (Joel 2026-11-21, page caching + PC-1
  A).** Each running copy of the website keeps saved pages in its own memory (at most 50 MB), with
  the time per page and per environment in one file in the code, `apps/web/src/page-cache.config.ts`;
  changing a time is a reviewed change, used from the next deploy.
  - Pages that only change with a new release (FAQs, Greatest story, Get ready, Contact, Donate)
    are kept until the next release, in dev and production.
  - Home, Stories, About, Next steps, Privacy and Terms (and their earlier versions): not kept in
    dev, 30 seconds in production. So in production a story that is taken down can show on Home or
    Stories for up to 30 seconds more, on top of the public API's 30 seconds: up to 60 seconds in
    total on Home and Stories, and 30 seconds on a story page (PC-2 B, Joel 2026-11-21).
  - Single story pages are never kept. Signed-in, staff, moderation, account, share, consent and
    sign-in pages can never be kept: a build check and the server refuse a file that lists one.
  - A saved page is never shown after its time, even if making a fresh one fails: the visitor
    gets the normal "try again later" message instead. A page whose stories, texts or founder's
    video couldn't be read is never saved (the visitor sees the usual message or "Video coming
    soon", and the next visit tries again). Saved pages hold nothing personal (sign-in
    runs in the browser), and the "noindex" header still applies to them.
  - **Built:** production's column is used once production exists.
- **While the database restarts, public pages keep working from the last copy.** Each running
  copy of the public API keeps its answers for 30 minutes; past their 30 seconds they are used only
  when the database can't be reached, instead of the restarting message, and browsers and CDNs
  are told not to keep them. So during a restart a story deleted in the last 30 minutes may still
  show: a rare case, accepted. A copy of the public API that has just started has nothing kept,
  so its visitors see the restarting message. (Cache B, Joel 2026-11-07)
- Every page works from 320-pixel phones to large desktops, in light or dark (following the
  device, with a switch), with text enlarged to 200%. Body text sits in a reading column of at
  most about 80 characters a line.
- **"Are you sure?" steps (CD-1 A and CD-2 B, Joel, 20 November 2026)** work the same everywhere
  (saving the submission limits, saving a legal text, removing a staff member, an Admin's Delete in
  moderation, and Delete and Edit on My submissions): the step sits in place of the button that
  opened it, with a bold question, what will happen, the action button named for what it does and
  the way out ("Keep it" when deleting, "Cancel" for saves and edits), side by side, stacked full
  width on phones. Keyboard focus lands on the question, never on the action button, so a second
  Enter does nothing; Escape means no and puts focus back on the button that opened it. Screen
  readers hear it as a question (an alert dialog named by the question).
- **Deleting for good always looks the same (DL-1 A as changed and DL-2 A, Joel, 20 November
  2026):** an Admin's Delete on the moderation review page, "Delete my account" on Your data and
  Delete on My submissions sit in a red-outlined "Danger zone" box with a warning sign, and the
  button is the solid danger red with a bin icon ("Delete", or "Delete my account"). Reject stays a
  plain red button among the decisions.
- **A switch acts at once (SW-1 B, Joel, 20 November 2026):** a switch is used only where pressing
  it changes the page straight away ("Favourites only" on Stories); its knob shows a ✓ when on. A
  choice saved later is a check box (the Themes panel's "★ Highlighted"). Check boxes are one
  22-pixel box, and pressing the words ticks it too (CB-1 A).
- **Open/close sections look the same everywhere (DS-1 A+E 4, Joel, 20 November 2026):**
  closed, link-coloured underlined words with a small triangle before them that turns down when
  open. Open, a short helper ("See all versions", "How to format it") hangs from a grey bar on its
  left, and long reading ("Read the full version 3") sits in a light panel with a fine edge. They
  are the browser's own open/close element: they work before the page's JavaScript loads, and the
  keyboard opens and closes them with Enter or Space.
- **One button look (BT-1 A, Joel, 20 November 2026):** every button, and every link that looks
  like one, is the library's: 44 px tall (48 px for the home page's large calls to action),
  semibold words, the site's keyboard outline and 8 px corners. In the header at 1280 px and wider
  with large text, the main links wrap onto more lines instead of running over the logo.
- **One look for notices (NT-1 A1, Joel, 21 November 2026):** a message that something happened
  or needs attention is a tinted box with a coloured bar on the left and the kind's icon, in one
  of four kinds by meaning: something went wrong (red), needs a second look (amber), done
  (green), worth knowing (teal), with an optional bold first line ("What our team said"). Each
  is announced as before: errors at once, news when the screen reader is free. Quiet context
  (the weekly limit, empty lists) stays the plain grey box.
- **A greyed-out button says why where the page knows (OT-2 A, Joel, 20 November 2026):** a
  short line under it, such as "Write a reason first." under Take down before a reason is typed
  ("Write a note first." for Send back and Reject).
- **Wide pages with columns** (Joel, 2026-11-17): a page laid out in columns may be wider than
  the site's 1200-pixel content width, as long as no single column is wider than 1200 pixels.
- The About and Next Steps pages play the founder's videos.

## Donations

- The Donate page offers **One-off** or **Monthly** and shows Stripe's own button for the
  choice. Stripe's page takes the payment, so we never handle card details. (D116)
- One-off: the donor chooses the amount, from £1 (starting at £10). Monthly: the donor chooses
  how many £1s a month (1 to 999, starting at 10). Monthly donors can change or stop their gift
  through Stripe's donor portal; the Donate page and My profile both link to it (Joel,
  2026-11-28).
- Dev uses Stripe's test mode only. Nothing about donors is stored in our database yet; Gift Aid
  comes after the charity is registered (planned, M4).

## Admin pages

- **One steady header, centred** (Joel, 2026-11-17; centred, OQ-4 D, Joel 2026-11-19): on every
  admin and moderation page, the staff menu, the page's title and its description are centred in
  the site's standard 1200-pixel container (the same as the site's header and footer), so they
  stay in exactly the same place when switching pages, on every screen size. In the staff menu the
  current page is bold with a teal line under it, like the site navigation's current page (Joel,
  2026-11-21). The content below
  keeps its own width, centred under them: the standard 800-pixel column for Staff, Themes, Block
  list and a story under review; the full 1200 pixels for Limits; wider on big screens for
  Consent texts and the moderation list, with no single column over 1200 pixels. Text inside
  cards and tables stays left-aligned. The page always keeps room for the scrollbar, so a page
  that scrolls doesn't shift sideways from one that doesn't. A story's review page has the staff
  menu in the same place but no page title or description of its own: its heading is the story's
  own title, inside the story exactly as the public will see it (Joel, 2026-11-17, OQ-3 A).
- **One staff link in the site's navigation** (Joel, 2026-11-14; one "Admin" link, Joel
  2026-11-20): Moderators and Admins see one more link, "Admin", after the public links, in the
  same row and style (no divider), so their header is the same height as everyone else's (from
  1280 pixels the account area is a little narrower so the row has room); only where the row
  genuinely has no room (very large text) does it wrap under them. In the phone menu
  it comes after a gap and line. It shows as the current page on the admin landing page and on every admin
  and moderation page. Signed-out people and Users don't see it, and nobody sees it until api-user
  has said their role (no flash of links). It reflects the role when the page was loaded; after a
  role change it updates on the next full page load or sign-in (the staff pages' servers check
  the role on every call).
- **Admin landing page** (`/admin`, Joel 2026-11-20): where the "Admin" link leads. The shared
  admin header with the staff menu for the person's role (a Moderator sees Moderation; an Admin
  sees every staff page), no page in it chosen, the title "Admin" and a one-line description, and
  nothing else. For Moderators and Admins; anyone else gets the same refusal as the moderation
  pages. The other staff pages are reached from the staff menu.
- **Limits** (Admins, on the site's full 1200-pixel content width): the submission limits in plain words with their units (the
  largest picture file in KB, 1 KB = 1,024 bytes, under "Pictures"), and the two
  deletion times (rejected stories, stories left in editing; G3 B, Joel 2026-11-11). One group
  at a time, picked from a side list (a "Group" drop-down on phones); a changed box is outlined
  in teal, and a save bar lists every unsaved change with Undo and Save (SL-1 C, Joel
  2026-11-17). Save lists the changes and asks to confirm. If another admin saved meanwhile, the page asks to
  reload. The settings keep the name and role of the admin who changed them last; there is no
  history of changes (no audit log: REQ-DAT-048 in docs/product/behaviour/data-kept.md).
- **Themes**: categories and themes on one page (drag on desktop, tap or keyboard on phones),
  delete confirmed by typing "delete <name>", and one Save for the whole picture. Deleting a theme
  removes it from every story. If someone else saved meanwhile, the page asks to reload.
- **Consent texts** (Admins): publish the next version of any of the four texts
  (`docs/product/behaviour/consent.md`, REQ-CON-029).
- The database can list stories hidden because their media broke or changed; there is no admin
  page for it yet.
- **All stories** (Admins only, R15, Joel 2026-11-05): a read-only list of every story in
  every status, drafts included, and each story with its status log and files. Moderators see
  stories from "waiting for review" on, through moderation. Built in api-admin; there
  is no admin page for it yet.
- Theme and category names are tidied (trimmed, single spaces, capital first letter); a
  duplicate name is refused. Deleting a category moves its themes to "Other", not highlighted.
- **Staff** (Admins): the staff list (email, role, who added them and when, baseline admins
  marked); add an `@heisreal.today` email as a Moderator or an Admin, change a role, remove someone
  (after "Remove …? They become a User."). See `docs/product/behaviour/accounts.md`, REQ-ACC-020.
- **Block list** (Admins): blocked emails and IP addresses, newest first, each with its note (or
  "No note yet"), who blocked it and when; block an email or an address with an optional note,
  change a note, and unblock one. See `docs/product/behaviour/accounts.md`, REQ-ACC-030.
- Planned (M5): the dashboard and the user list.

## Data kept and deleted

- **Abandoned drafts:** a draft (a story never sent for review) nobody has touched (no edit, no
  resumed upload) for 186 days (about 6 months) is deleted, with its files, by the nightly clean-up at 03:30 London time.
  (D71) The emailed warning before that comes with the Emails milestone.
- **Rejected stories** are deleted, with their files, by the same nightly clean-up 90 days after
  the decision (only while still rejected: a rejection overturned, OV-1 C, stops the clock); until then the person can read the moderator's note and download it with their
  data. **Stories left in editing** after being sent at least once (sent back, or taken down with
  Edit) are deleted once nobody has touched them for 186 days, by the same clock as drafts (last
  edit, or a resumed upload; being sent back or taken down counts as a touch). Admins change both
  times on the Limits page (7 to 3,650 days), and a change moves every story's date at once.
  Waiting, published and hidden stories are never deleted this way. My submissions shows the date
  on each such story, as for drafts. (G3 B, Joel 2026-11-11)
- **Leftover videos** at Bunny that no story uses, older than 48 hours, are deleted by the same
  nightly clean-up. It deletes at most 50 of each kind a night. It started in "report only" mode
  and switches to real deletions after a night whose report looks right (on dev it still only
  reports).
- **Deleting an account** (`docs/product/behaviour/profile.md`, REQ-PRO-024) keeps only the account record marked deleted
  and the sign-in fingerprint. Their files at Bunny and their Clerk account go straight after;
  anything that fails is retried every night, slowly, until it is done, never given up; from its
  third failure on, every failure also logs an error line for a developer (RT-11). (D39, D40,
  D82)
- The record of what a person submitted in the last 7 days (for the weekly limit) is kept 7 days
  and deleted with the account. Upload records stay when a story is deleted, so the upload limits
  still count them.
- **Request keys** (which stop a resent request being applied twice) are deleted by the nightly
  clean-up once they expire, 24 hours after the request. (Joel, 2026-11-05)
- **Media jobs** (ids and times only) are deleted by the nightly clean-up 30 days after they
  ended, and with their file before that. (J2, Joel 2026-11-07)
- **The IP address a story was sent from** is cleared by the nightly clean-up 30 days after it was
  sent (the status entry itself stays), and goes with the story. **The email a story was sent
  with** is kept as long as the story and goes with it, or with the account (EM-1 B, Joel
  2026-11-17). **The block list** is kept until
  an Admin removes an entry, even after the person deletes their account. (G21 D, Joel 2026-11-11)
- Backups are nightly, in the UK, and age out; they aren't edited after a deletion. Restoring one
  replays the erasures logged since it was taken: [restore runbook](runbooks/restore.md).
- Our services' logs are stored in London for 30 days (D101), and a copy in Axiom, in the EU
  (Frankfurt; its free plan has no UK region), also for 30 days. (LG-3, Joel 2026-11-25)
- **Where data lives:** in the UK wherever possible (London), declared in our infrastructure
  code. Exceptions: video and audio files at Bunny in Frankfurt (D89); the logs' copy in Axiom in
  Frankfurt (LG-3); Clerk in the US (D6);
  Bunny's delivery network serves files worldwide.

## Rate limits

How often one caller may ask the site and its services (Joel 2026-11-21, rate limiting RL-1 to
RL-10; `project/context/research/rate-limiting.html`).

- **The numbers** (RL-2, Joel 2026-11-21: "dont rate limit moderators or admins themselves when
  authed but do rate limit unauthenticated requests strictly. General user and public rate limits
  are fine"), per caller and per running copy:
  - website pages and actions 600 a minute per visitor; the sitemap 2 a minute;
  - api-public-read: direct callers 120 a minute; the website's own calls share 3,000 a minute;
  - api-user: reads 120 a minute, changes 60 a minute, upload links 20 an hour, "Download my
    data" 2 an hour, deleting 10 a minute; the browser's error reports 60 a minute per address,
    signed in or not (LG-13a A, Joel 25 Nov 2026);
  - api-admin: **a signed-in moderator or admin is never limited.** Only requests api-admin
    refuses for sign-in count (not signed in, a refused or ended sign-in, or signed in without a
    staff role or before the site knows them), 10 a minute per address; an address over that gets
    the generic error for its next requests, before sign-in is even checked. A moderator's
    refusal from an Admin-only page or action is a normal answer and isn't counted. Known side
    effect, accepted by Joel: a flood from an address a moderator shares (e.g. a church network)
    blocks that moderator there too, for up to a minute;
  - every service's health check 60 a minute.

- **Counted in each running copy's memory only** (RL-1 A, RL-6). Nothing goes to the database,
  Redis or an edge service, and no address is written anywhere: a count lives in memory for its
  window, then goes (RL-3). With two copies a caller can get up to twice a limit, and a copy that
  restarts starts its counts again. That's fine for a guardrail; no number is a site-wide promise.
- **Sliding window** (Joel): a caller's count covers the last full window (for example the last
  60 seconds), not a clock minute that resets, so waiting for a reset and bursting doesn't work.
- **Who counts as one caller:** the caller's IP address as Google's front end saw it. An IPv6
  address counts as its /56 network, so one home or phone can't get a fresh allowance by changing
  address inside its block.
- **Where it counts** (RL-8 A):
  - the website counts each visitor's page loads and actions; the sitemap has its own small
    allowance; images, scripts and other static files aren't counted;
  - api-user counts each caller, by groups of routes (reads, ordinary changes, upload requests,
    "Download my data", deleting); deleting has its own count, so a busy account can still
    delete its story or itself; the browser's error reports (below, "When something goes wrong on
    our side") have their own count too, signed in or not, at the same number as ordinary changes;
  - api-admin counts only refused sign-ins, per address (above);
  - api-public-read counts each caller, except the website's own server: its calls carry a
    private key and share one large allowance.
  - Clerk's and Bunny's webhooks have no limit yet: their signatures are checked, and a ceiling
    waits until their real bursts are known.
- **What a limited caller sees** (RL-5, Joel: "we dont want people experimenting with breaking or
  bypassing the rate limiter and being shown their progress via detailed errors"): exactly our
  generic server error. The APIs answer as for any unexpected failure (status 500, the same
  body and headers), with no "too many requests" status, no remaining-count or retry headers and
  no special wording. The website answers exactly as when a page crashes (the same status and
  headers) with the site's error page ("Something went wrong. Please try again later.", with "Try again"), for page loads,
  in-site navigation and server actions alike. Only our private logs say it was a limit: one line when a
  caller first goes over, naming the group, never the address.
- **Changing a number** is a reviewed change to one table in the shared code and a deploy
  (RL-9 A). Limits apply only where Cloud Run runs the service; a local run has none.

## When something goes wrong on our side

- **People never see error codes or backend state (Joel, 2026-11-09:** "dont reveal to the users
  the error code from the backed or its error type/ state, just say try again later"**),
  except that a restart is named, with its countdown** (Joel, 2026-11-09: "for errors we should
  reveal when compute is restarting with a count down but for any other error it should be
  generic"; "When the database restarts", below). Whatever else went wrong on our side (a server
  error, a technical refusal, a rate limit), web says only "Something went wrong. Please try
  again later." on every page, admin pages included: no HTTP status, error code, error type or
  what the server is doing. Where it helps, it adds what of the person's is safe ("Your story is
  saved."). The logs keep the full detail.
- **Two errors that say nothing about our side get their own message (LG-13c, Joel, 25 Nov 2026:**
  "use conditional messages based on what the error is if non sensitive, if the error is
  sensitive then output a generic error"**).** Both still end with the reference line.
  - **A crash in the page in the browser** (the page's own JavaScript failed): "This page stopped
    working. Reloading it usually fixes this.", with _Reload page_ and _Go to the home page_. A
    page that fails while the server builds it is not this case: it shows the generic message.
  - **A call to our APIs from the browser that got no answer** (offline, or no answer within the
    time allowed): "We couldn't reach He Is Real. Check your internet connection and try again."
    Where the failure is a screen that didn't load, it has a _Try again_ button; where the person
    pressed a button (Save, Send, Delete), that button is how they try again, and what of theirs
    is safe follows ("Your story is kept on this device."). An answer that came but couldn't be
    read, a server error, a refusal and a rate limit (which looks like a crash, RL-5) all keep the
    generic message; the restart countdown is unchanged.
- **Every such error, and the restart countdown, shows a reference under it (LG-1, LG-1b A,
  LG-1c; Joel, 22 Nov 2026: "every error must have a reference and reference be unique")**: a
  small quiet line "Reference: 0193…" with a Copy button (none on a card's player, whose message
  sits over the picture and takes no presses; the reference can still be selected). It is a UUID v7 that means nothing to
  the person; we search the logs for it. The browser makes one before each call to our APIs and
  sends it as the call's trace id, so the API's log line has the same one; when there is nothing
  to link (a page that couldn't be made, a crash in the page) the error screen makes a fresh one.
  It replaces the "no request id" part of the rule above; codes, status and error types stay
  hidden. Messages about the person's own input have none.
- **The browser reports only its own failures (LG-1c, LG-9a; Joel, 22 and 24 Nov 2026).** A crash
  in the page's JavaScript, and a call that got no answer (offline, a timeout), send api-user one
  small report: the reference, the page's path and which of the two it was. A "no answer" report
  goes once the page can reach us again, and is tried three times at most, then dropped (RT-13).
  Reports are kept in the page's memory only, never the browser's storage, and are lost if the
  page closes first. Server errors are never reported from
  the browser: the servers log them.
- **Mistakes people can fix stay visible** (Joel, 2026-11-09: "errors caused by user mistakes
  should be visible. errors where the backend is crashing or would be useful for attackers should
  be generic to the public (except for the restart countdown)"): a field too long, a file too
  big, a limit reached, a story changed in another tab. The APIs keep their own codes; only what
  web shows changed. Web shows an API's own message only for the codes on a fixed list of input
  refusals (`INPUT_REFUSALS` in `apps/web/src/lib/api-user.ts`); the codes about our side are
  listed too (`SYSTEM_CODES`), and a test (`error-codes.spec.ts`) fails when an API answers a code
  that is on neither list, so someone decides which it is before it ships. Any code web doesn't
  know still gets the plain message.
- **Retries stop at three tries (Joel, 2026-11-27: "cap any retires on the system to 3,
  otherwise it needs to be either picked up by cleanup job or raised as an error for a developer
  to look at"; RT-1, RT-2, RT-3, RT-16, RT-17).** Three means three tries in all, the first one
  included. Every place the system tries something again on its own is one of four kinds:
  - **A person is waiting** (two saves colliding, "Delete my account", autosave of a draft changed
    in another tab, a piece of an upload): three quick tries, then the person sees the message
    they would have seen anyway ("Something went wrong. Please try again later.", "Your story
    couldn't be saved…", "Upload failed" with _Try again_).
  - **Background work** (media jobs, the 18:00 resend, putting the baseline Admins in place when
    api-admin starts): three tries, then the nightly clean-up picks it up where there is one; the
    clean-up also stops after 3 nights. Then one error line is logged, and for a story the
    moderators' list shows "Can't be reviewed yet: a problem on our side".
  - **A duty that must finish** (deleting an erased person's files and sign-in account, a deleted
    story's pictures): keeps trying for ever, slowly, and logs an error line at every failure from
    the third on.
  - **Finding the way back** (reconnecting to the database after a restart, the media worker
    renewing its certificate, re-reading a secret or the log token): not capped, so the site comes
    back by itself after a database restart; the certificate renewal logs an error line from its
    third failure on.
  - Only what passes by itself is tried again (a collision, a timeout, "busy"), never a refusal,
    and each action is retried in one place only. Waiting in line is not a failure. When a save
    needs its third try, the log says which record was fought over.
  - For now a developer is told only by that one clearly named error line in the logs; an alert
    that emails comes later, with emails and alerts. The numbers were not measured first: one is
    raised later only where errors show a real need.
- Pages that expect "not found" or "not allowed" explain it themselves ("This draft no longer
  exists", a story page that isn't there, "This page is for admins" or "for moderators"): that is
  not backend state.

## When the database restarts

The database runs on Google's cheap "Spot" capacity in dev and production, which Google can take
back at any time; it then restarts elsewhere within a few minutes, and no data is lost. (Joel,
2026-11-07: "we can handle occasional forced restarts")

- Public browsing keeps working from the public API's kept copies (Browse and themes, above).
- Anything else (signed-in pages, saving, sharing, uploads, admin pages) shows a calm message:
  "Our compute is currently restarting. Please try again in about 2 minutes." It's the one error
  web names (Joel, 2026-11-09). The minutes count down in the browser from the server's estimate
  (whole minutes, rounded up); when the countdown runs out it says "Please try again later."
  instead, never "about 1 minute" or 0. Without JavaScript the page shows the server's estimate
  as it was.
- After a save, a submit or an upload, the message shows at the bottom of the screen ("Our
  compute is currently restarting. Please try again in about N minutes.", then "… Please try
  again later.") and the page keeps what the person typed. A submit or an upload in the share
  flow says the same where it was tried, adding "Your story is saved."; other places that show
  their own error after an action (saving a draft, admin pages) show the plain "Something went
  wrong. Please try again later." there, with the named countdown at the bottom.
- The estimate: 2 minutes (a setting, `DATABASE_RESTART_ESTIMATE_SECONDS`) counted from when that
  copy of the service first saw the database go, never less than 1 minute.
- The message at the bottom of the screen goes as soon as the next thing the browser asks
  api-user or api-admin is answered, on the same page or after moving to another one.
- A copy of a service that starts while the database is away starts anyway and gives the same
  message (counted from when it first failed to connect) until it has connected; once
  connected, nothing changes. (Joel, 2026-11-07: "gap a")
- But a copy whose sign-in the database answers and refuses (a wrong password, an unknown
  namespace or database, a permission error) doesn't start at all, so a broken deploy never
  replaces the working version. Only "no answer" counts as a restart. Once a copy has connected,
  every later failure counts as a restart. (Joel, 2026-11-08: "differentiate between restarts
  with no response and problems caused by an error like a password error")

## Dev and test environment

- Milestones M1 to M8 are built and tested on the dev site only, with made-up stories. Then
  "Real stories" brings in the 24 existing testimonies, then "Go live" opens the real site, then
  Emails. (D46, D87)
- The dev site uses Google's own web addresses (`*.run.app`); heisreal.today stays with the
  prototype until Go live. Dev isn't listed by search engines. (D7)
- Dev has about 25 obviously fake stories covering every type and status, with fake people and
  short test videos. "Reset dev data" puts it back in about a minute. (D47, D49)
- Automatic tests sign real test people in on dev after each deploy, and clean up what they
  upload. Dev's test accounts are trusted submitters (never outside dev). (D50)
- **Public submissions open only once emails work,** so nobody shares a testimony without a
  confirmation. Go live may put the site up first; the 24 imported testimonies need no emails.
  (D95, D87)
- Error tracking (Sentry) and visitor statistics (Umami) are not part of this phase. (D5)
- YouTube is a later feature; Bunny.net is the only video host. (D8)
