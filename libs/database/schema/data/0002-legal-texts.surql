-- data/0002-legal-texts.surql (runs once; recorded in _migration by the runner, in the same
-- transaction). Version 0 of each of the four legal texts, in every environment: drafts, marked
-- "to be reviewed before go-live", until an Admin saves version 1 at /admin/consent. Before
-- production a text is changed here, in place, and dev is wiped and rebuilt (WORK-010).
CREATE termsOfUseAgreement:0 CONTENT { content: "> **Draft, to be reviewed before go-live.**

These terms are the agreement between you and He Is Real Today, a UK not-for-profit (charity
registration pending), when you use heisreal.today with an account. They’re short, so please
read them.

## 1. Who can use the site

Anyone can read the stories. To have an account you must be 18 or over, and by agreeing to these
terms you confirm that you are. The site isn’t for children.

## 2. Your account

You sign in through Clerk, our sign-in provider. Keep your sign-in details to
yourself. You can delete your account at any time from your account page: that deletes your
stories and what we keep about you, apart from the few records our privacy notice explains.

## 3. What you may post

Only your own story, told truthfully. Nothing unlawful, hateful or abusive, nothing that names
or shows other people without their permission, and nothing that belongs to someone else (music,
film clips, photos) unless you have the right to use it. You keep the copyright in your story;
you let us store it, show it to our moderators and, once approved, publish it on heisreal.today.

## 4. Moderation

Every story is reviewed before it’s published. It may be approved, sent back to you for changes
or declined, and we tell you why. We don’t rewrite your story: if something needs changing, we
ask you.

## 5. Our right to remove content

We may take a story down, or close an account, if it breaks these terms, if the law requires it,
or to protect someone. Where we can, we tell you why.

If someone breaks these terms, we may block their email address and the internet (IP) addresses
they used from creating an account or sharing stories. A block stays even if the account is
deleted.

## 6. Your right to withdraw or delete

Your story stays yours. You can take a story off the site to edit it, or delete it, at any time.
An edited story is reviewed again before it’s back. You can delete your whole account.

## 7. No warranties

We run the site with care, but we provide it as it is, without promising that it will always be
available or free of mistakes. Stories are personal accounts of faith, not advice. Nothing in
these terms limits a liability that the law doesn’t allow us to limit.

## 8. Changes to these terms

When these terms change, we show you what changed and ask you to agree before you use your
account again.

## 9. The law

These terms are governed by the law of England and Wales, and its courts deal with any dispute.
If you live in Scotland or Northern Ireland, you can also go to your local courts.

Questions: [info@heisreal.today](mailto:info@heisreal.today).
" };
CREATE testimonyConsent:0 CONTENT { content: "> **Draft, to be reviewed before go-live.**

## Your story

By ticking this box you give He Is Real Today your explicit consent to store and publish every story you submit,
with everything that comes with it: your words, recordings and pictures, the themes you choose
and the name you choose to show. A story about your faith reveals your religious belief, which
UK data protection law treats as special category data (UK GDPR Article 9), so we only keep it
with your explicit consent. This one consent covers every story you share with us.

We keep your story in our database for review, and once it’s approved we publish it on
heisreal.today.

We may use automated tools, including AI, to check a story against our sharing principles and
submission criteria before it’s reviewed. The check gives each story numbers that are used in
its review.

We may also use automated tools, including AI, to work with your
story: for example to make a transcript and captions of a recording, or a short summary to help
our moderators and readers. The tools and the companies that run them are listed in our privacy
notice.

## Who sees it

While it’s a draft: you, and a small number of our admins (for support and safety).
While it’s waiting for review: you and our moderators.
Once it’s approved: anyone visiting heisreal.today.

## Changing your mind

You can edit or delete any story, or delete your account, at any time. Editing a published story
takes it off the site until it’s approved again; deleting your account deletes all your stories
and ends this consent.

A draft is deleted automatically after 186 days (about six months) without an edit or a renewed
upload link.

Agreeing to this doesn’t take away your right to object to any edit of your story, or to the way
it’s presented, if you feel it misrepresents you. Our privacy notice explains your other rights.
" };
CREATE socialMediaSharingConsent:0 CONTENT { content: "> **Draft, to be reviewed before go-live.**

This is optional, and it’s for this story only: saying no changes nothing about your story on
heisreal.today.

If you tick the box, you give He Is Real Today permission to share this story, once it’s
published and with the name you chose to show, in these ways and only these:

- on He Is Real Today’s own accounts on YouTube, Instagram, TikTok and Facebook;
- edited and clipped: shorter clips, still images, captions, subtitles and translations, as long
  as they don’t change what you meant;
- given to partner churches and Christian ministries we work with, for their own websites,
  social media accounts and services;
- shown at events and church services, and in printed material such as leaflets and posters;
- in paid adverts that promote He Is Real Today on the platforms above.

Anything not listed, including any platform not named, isn’t covered: we’d ask you first. The
platforms are run by companies outside the UK, mostly in the United States.

## What you’re giving

This is copyright permission: you keep the copyright in your story and let us use it in the ways
above. Once given, it can’t be withdrawn.

## If you change your mind about the story

You can still take the story down to edit it, or delete it, at any time: from then on we make no
new use of it.
We can’t recall copies already shared, by us or by others (reshared posts, partner churches’ own
channels, printed material). If you’d like it taken down from our own social media accounts, ask
us and we’ll look at your request with care.
" };
CREATE privacyNotice:0 CONTENT { content: "> **Draft, to be reviewed before go-live.**

## Who we are

He Is Real Today (heisreal.today) is a UK not-for-profit; charity registration pending. We share
real stories of Christian faith. We decide how the information on this site is used (we’re its
controller), and we follow UK data protection law. We never sell your information, and we don’t
use it for advertising.

## What we collect

- **Your account.** Clerk, our sign-in provider, holds your email address, your name if you give
  one, and how you sign in. Our own database holds only Clerk’s id for you.
- **Your stories.** What you write, record or upload (text, video, audio and pictures), the
  themes you choose, the name you choose to show, and where each story is in review, with our
  moderators’ notes to you. While a story is a draft, you and a small number of our admins (for
  support and safety) can see it; once you submit it, our moderators can see it too. If you
  record in the browser, the recording stays on your device until you choose to use it, then it
  is uploaded like a file.
- **Checks on your stories.** We may use automated tools, including AI, to check a story against
  our sharing principles and submission criteria before it’s reviewed. The check gives each
  story numbers that are used in its review.
- **Your agreements.** Which version of the terms of use and the testimony consent you agreed
  to, and when; and, for each story, whether you agreed to social media sharing.
- **Favourites.** The stories you heart while signed in.
- **Limits.** How many stories you’ve started, when you submitted stories, and when you uploaded
  files and of what kind (video, audio or picture), to keep things fair.
- **Security logs.** Our servers’ records of requests, such as your IP address and browser, to
  keep the site working and safe.
- **Where a story was sent from.** The IP address each story is sent from, kept for 30 days, so
  we can stop abuse.
- **The email a story was sent with.** The email address each story is sent with, so we can
  stop abuse.
- **Block list.** If we block someone for breaking our terms of use, their email address and the
  IP addresses they used, and a short note on why.

## Where it’s stored and processed

- **Google Cloud, London:** the website and our services (Cloud Run), our database (SurrealDB
  on Google Kubernetes Engine), our message queue, nightly backups and logs.
- **Bunny.net:** story pictures in London; videos and audio in Frankfurt, Germany, because Bunny
  can’t store them in the UK. Bunny’s network delivers published media from servers around the
  world, through links that expire. Bunny also keeps the original file of each video you upload,
  exactly as you sent it, so we can prepare it for other uses later (such as social media, only
  where you agreed to sharing). It is never shown on the site, and it is deleted with the video.
- **Clerk, United States:** sign-in, with your email address and name.
- **Cloudflare:** protects sign-in from bots, for Clerk.
- **Stripe:** payments on our donate page, on Stripe’s own pages.
- **A computer we look after in the UK:** background checks on uploaded videos and audio, and
  turning their speech into transcripts and captions with an AI tool that runs on that computer.
- **OpenRouter and TypeSafe AI, both United States companies:** the AI check of stories.
  OpenRouter is our processor. It passes each request to TypeSafe AI, which runs the check. We
  send the story’s title, the names of its themes, and its written text or transcript. We don’t
  send your name or email address, though the story’s own words may include names. We only use a
  route on which neither company keeps the words after the check has answered or trains its AI
  models on them. OpenRouter handles the words in the United States. TypeSafe AI is based there
  too, but doesn’t say in which countries its computers run. OpenRouter gives a small sample of
  requests a topic label for its statistics, and keeps the label without anything that links it
  to us or to you.
- **AI tools:** summaries of stories (listed here, with where they run, before we start using
  them).

Where information leaves the UK (to Clerk in the United States, Bunny in Germany, and OpenRouter
and TypeSafe AI for the AI check), the transfer is protected as UK law requires. For the AI
check, that protection is standard contractual clauses and the UK Addendum to them, in our
agreement with OpenRouter.

## Why we use it

- **Your stories, including the AI check:** your explicit consent (UK GDPR Articles 9(2)(a) and
  6(1)(a)), given with the testimony consent.
- **Sharing a story beyond this site:** your consent for that story.
- **Your account and favourites:** to provide the service you signed up for (a contract,
  Article 6(1)(b)).
- **Security logs, limits, deleted-account records, the IP address and email address each story
  is sent with, and the block list:** our legitimate interest in keeping the site safe, fair and accountable
  (Article 6(1)(f)).

## How long we keep it

- **Drafts:** deleted automatically after 186 days without an edit or a renewed upload link.
- **Submitted and published stories:** until you delete them or your account. Editing a
  published story takes it off the site until it’s approved again.
- **The AI check’s numbers:** as long as the story.
- **What we send for the AI check:** OpenRouter and TypeSafe AI don’t keep the words after the
  check has answered. Two exceptions: either company may keep a request that its automatic tools
  flag as abuse, and anything the law makes it keep. OpenRouter’s tools check everything sent
  through it for child sexual abuse material, and its staff may read and report what they flag.
  Both keep records that don’t hold the words, such as the time and the size of the request.
- **Your account:** until you delete it. Then we delete your stories, media, favourites and
  agreements, and Clerk deletes your sign-in details.
- **What stays after that:** a record that an account existed and was deleted, under an
  internal number; and a one-way fingerprint of your Clerk id, so a deleted account can’t be
  re-created.
- **Block list:** blocked email and IP addresses until we remove them, even after the account is
  deleted.
- **The IP addresses stories are sent from:** 30 days.
- **The email address a story was sent with:** as long as the story. It goes when the story or
  your account is deleted.
- **The record of when you submitted stories and uploaded files:** 7 days, even if you delete the
  story. It goes sooner if you delete your account.
- **Backups:** deleted after 30 days.

## Your rights

- **See your data:** Download my data, on your account page, gives you a file of your stories,
  your agreements, your favourites and the records we keep about your account.
- **Correct it:** edit your stories, or your name and email in your account settings; ask us for
  anything else.
- **Delete it:** delete a story, or your whole account, from your account page. That’s also how
  you withdraw your testimony consent.
- **Object or ask us to limit what we do:** write to us.
- **Complain:** to the Information Commissioner’s Office, at
  [ico.org.uk/make-a-complaint](https://ico.org.uk/make-a-complaint/). We’d like the chance to
  put things right first.

## Cookies and storage {#cookies}

We only use the cookies and storage the site needs to work, or to remember a choice you made,
like the theme or a video’s playback speed. We don’t use advertising or tracking cookies, and we
don’t run analytics.

That’s why there’s no cookie banner: nothing here needs your consent. If we ever want to use
anything that isn’t essential, we’ll ask you first.

| Name                      | Set by                                                                                              | What it’s for                                                                                                                                                                                                                                                                                                                                                                                                                                                       | How long                                                 |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `theme`                   | This site (local storage)                                                                           | Remembers the light or dark theme you picked. Only saved if you use the theme button.                                                                                                                                                                                                                                                                                                                                                                               | Until you clear it                                       |
| `__client_uat`            | Clerk, our sign-in provider (cookie)                                                                | Tells the site whether you’re signed in, so sign-in works across pages.                                                                                                                                                                                                                                                                                                                                                                                             | 1 year                                                   |
| `__session`               | Clerk (cookie)                                                                                      | Keeps you signed in. Only set when you sign in.                                                                                                                                                                                                                                                                                                                                                                                                                     | Minutes, renewed while you’re signed in                  |
| `__clerk_environment`     | Clerk (local storage)                                                                               | Keeps a copy of the sign-in settings, so sign-in loads quickly.                                                                                                                                                                                                                                                                                                                                                                                                     | Until you clear it                                       |
| `heisreal:device-hearts`  | This site (local storage)                                                                           | The stories you hearted on this device: while signed out, or signed in before agreeing to the terms of use, and which of them were added to an account from here. The list stays in your browser, and we keep no copy of it. To show these stories in My favourites, or to offer adding them to your account, your browser tells our site which stories they are, without saying who you are. Only if you choose Add are they saved to your account. | Until you remove the hearts or clear this browser’s data |
| `__cf_bm`, `_cfuvid`      | Cloudflare, for Clerk, on Clerk’s domain (cookies)                                                  | Protect sign-in from bots.                                                                                                                                                                                                                                                                                                                                                                                                                                          | 30 minutes, or until you close the browser               |
| `bunny_stream_settings_…` | Bunny.net, our video player (local storage, in the video player at player.mediadelivery.net)        | Remembers the playback speed, volume or mute you chose. Only saved if you change one of them.                                                                                                                                                                                                                                                                                                                                                                       | Until you clear it                                       |
| `m`                       | Stripe, our payment provider (a cookie on Stripe’s domain, m.stripe.com, from the donate page only) | Helps Stripe detect fraud before you pay.                                                                                                                                                                                                                                                                                                                                                                                                                           | About 13 months                                          |
| `__clerk_db_jwt`          | Clerk, on the development site only (cookie)                                                        | Connects your browser to Clerk’s development setup.                                                                                                                                                                                                                                                                                                                                                                                                                 | 1 year                                                   |

Clerk’s optional product telemetry is turned off, so it neither stores anything nor sends usage
data.

Story videos and audio, and our founder’s introduction on the About page, play in Bunny.net’s
player. It stores nothing on your device unless you change a player setting (listed above).
While a video plays, it sends Bunny playback statistics (which video, and how long it played) so
we can tell that videos work.

## Donations {#donations}

Donations are processed by Stripe, our payment provider, on its own secure pages, and
[Stripe’s privacy policy](https://stripe.com/gb/privacy) applies to the details you give there.
We never see your card details, and we keep no record of your donation on this site.

## Questions

Email us at [info@heisreal.today](mailto:info@heisreal.today).
" };
