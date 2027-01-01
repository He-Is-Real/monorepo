import { recordKey } from '@heisreal/http';
import type { MediaUrls } from '@heisreal/story-cards';
import { agreementOf } from '../account/agreements';
import type { ClerkProfile } from '../erasure/clerk-backend';
import type { Held, Opt } from './export.store';

/** How long the file's media links work: 7 days, time to save every file (Joel, 2026-11-06, B). */
export const LINK_SECONDS = 7 * 24 * 60 * 60;

/** The Bunny ids of the person's video and audio files, to ask Bunny which MP4 copies they have. */
export function heldVideoIds(held: Held): string[] {
  return held.stories.flatMap((s) =>
    (s.media ?? []).flatMap((m) => (m.bunnyVideoId ? [m.bunnyVideoId] : [])),
  );
}

const iso = (d: Opt<string>) => (d ? new Date(d).toISOString() : null);
const or = <T>(v: Opt<T>): T | null => v ?? null;

/** What each part of the file is, in plain words (the contract's `about.sections`). */
const SECTIONS = {
  account:
    'Your account here: its id in our database, when it was made, and your role on the site.',
  signIn:
    'What Clerk, the company that runs our sign-in, holds about you: your names, email addresses, phone numbers, any accounts you sign in with (such as Google), your picture if you gave one, and when you made the account and last signed in. We read it from Clerk when you asked for this file; we don’t keep a copy. You can change it under Manage account.',
  stories:
    'Every story you have started or shared, whatever its status, newest first: its words, themes and name on the story, and whether it is on the site now. "pageUrl" is the link to the story’s page on our site while it is on the site, and empty (null) while it is not. "statusHistory" is everything that happened to it, oldest first: what happened ("action": sent for review, taken down to edit, sent back for changes, approved, not accepted, hidden or shown again, or a new file or picture added while editing), who did it ("person" is you, "moderator" one of our moderators, but never which one, and "system" the site itself, which hides a story while its video or audio can’t play and shows it again once it can), the status it was left in (editing, pending, approved, hidden or rejected), any feedback a moderator gave you, which edit of the story it was about ("storyVersion"), and when. When you sent it, "senderIp" is the internet (IP) address you sent it from: we keep it for 30 days, so we can block the address of someone who breaks our terms, then delete it, so older entries have none. "senderEmail" is the email address you sent it with: we keep it as long as the story, so we can stop abuse. A video or audio story has its id at Bunny, the company that stores and plays our videos, and a link to download it as an MP4 file ("mp4Url": the largest size Bunny made, up to 1080p; empty for a file Bunny made no MP4 of, which is any file it finished before we turned MP4 copies on in November 2026, or one it hasn’t finished yet); a story’s picture has a link to the picture. These links work for 7 days, until the time in "linksExpireAt"; ask for a new file to get new ones. "deletesAt" is when we will delete the story: a draft, or a story you were changing after sending it, once nobody has touched it for a while, or a story we didn’t accept, a while after we decided. "socialMediaSharingConsent" is the version of our social media sharing consent you ticked for that story at the end of its upload, and when (null if you didn’t tick it). We only ever share a story while it is on the site.',
  agreements:
    'The versions of our terms of use, our testimony consent and our sharing principles you agreed to, and when (null if you haven’t). Their words are on our site, under “Your consent” on My profile. Deleting your account withdraws them, and we keep no record of them afterwards.',
  favourites:
    'The stories you hearted, newest first, and when. Hearts are private: nobody else sees them, not even the story’s author. The stories belong to their authors, so this file only says which ones, with a link to each one’s page on our site ("pageUrl") while it is public, and empty (null) while it is not.',
  limits:
    'The limits on starting and submitting stories and uploading files that apply to you now ("effective"; null means no limit), and any limits an admin set for you alone ("overrides"; "trusted" means the usual limits don’t apply).',
  submissions:
    'When you sent a story for review in the last seven days. We keep these for seven days to apply the weekly limit, then delete them.',
  recentUploads:
    'When you started uploading a video, audio file or picture in the last seven days, and which of these it was, but not which story it was for. We keep these for seven days to apply the upload limits, even if you delete the story, then delete them.',
  uploads:
    'Each video, audio file or picture you uploaded for the stories you have here: which story, the kind of file, its size and length, and when. When you delete a story, we delete these with it. The link to download a story’s video or audio is with the story, under "stories" ("mp4Url"). A file you replaced or removed stays in this list until we delete it. A video or audio file we transcribed has its transcript ("transcript"): each paragraph’s start, in milliseconds from the start of the file ("startMs"), and its words ("text"); empty (null) for a picture or a file not transcribed (yet).',
  requestKeys:
    'Codes your browser sent with your recent changes, so that pressing a button twice does a change only once. Each is deleted after 24 hours.',
} as const;

const NOT_INCLUDED = [
  'Your video and audio files exactly as you uploaded them. Bunny keeps the original file of each video until the video is deleted, but it isn’t part of this download: use each item’s "mp4Url", under "stories", to download the MP4 file Bunny made from it. Our servers never carry your media. Ask us for help if an item has no MP4 link.',
  'Who moderated your stories. You get every decision and the feedback to you, not the moderator’s name or id.',
  'The numbers our automated AI check gives your stories. They are working notes used in reviewing a story, and we don’t show them to you on the site or in this file.',
  'Your sign-in sessions and devices, which Clerk keeps. You can see and end them under Manage account.',
  'Anyone else’s data, including the words of the stories you hearted.',
] as const;

/** fn::limits::effective's limits (the contract's `AccountExport.limits.effective`). */
const EFFECTIVE_LIMITS = [
  'openDraftsMax',
  'submissionsPer7Days',
  'uploadRequestsPerHour',
  'uploadsPer7Days',
  'videoMaxBytes',
  'audioMaxBytes',
  'mediaMaxSeconds',
] as const;

/** The contract's `AccountExport`. */
export function toExport(
  held: Held,
  {
    role,
    signIn,
    urls,
    siteUrl,
    mp4Heights,
    generatedAt,
  }: {
    role: string;
    signIn: ClerkProfile;
    urls: MediaUrls;
    /** The site's public origin (web_site_url), for links to story pages; `null`: no links. */
    siteUrl: string | null;
    /** Each video's largest MP4 copy at Bunny, by its Bunny id (absent: none). */
    mp4Heights: ReadonlyMap<string, number>;
    generatedAt: Date;
  },
) {
  const publishedAt = new Map(held.published.map((p) => [p.id, p.publishedAt]));
  const historyOf = (story: string) =>
    held.history
      .filter((e) => e.story === story)
      .map((e) => ({
        action: e.action,
        status: e.status,
        actor: e.actor,
        comment: or(e.comment),
        storyVersion: e.storyVersion,
        at: iso(e.at) as string,
        publishedAt: iso(e.publishedAt),
        hiddenReason: or(e.hiddenReason),
        senderIp: or(e.senderIp),
        senderEmail: or(e.senderEmail),
      }));
  // A story's page link only while the story is public; otherwise null.
  const pageUrl = (slug: string) =>
    siteUrl ? `${siteUrl}/stories/${encodeURIComponent(slug)}` : null;
  const heartedPage = new Map(
    held.heartedPublic.map((p) => [p.id, pageUrl(p.slug)]),
  );
  const limits = held.limits ?? null;
  return {
    about: {
      format: 'he-is-real-my-data',
      // 2: each story's whole status history replaced its list of moderation decisions.
      // 3: hearted stories' publicPath replaced by pageUrl.
      formatVersion: 3,
      generatedAt: generatedAt.toISOString(),
      linksExpireAt: urls.linksExpireAt(),
      summary:
        'Everything He Is Real Today holds about you, as you asked for it. Each part is explained in "sections" below, and "notIncluded" says what this file leaves out and why. Times are in UTC.',
      sections: SECTIONS,
      notIncluded: NOT_INCLUDED,
    },
    account: {
      id: held.user!.id,
      createdAt: iso(held.user!.createdAt) as string,
      role,
    },
    signIn,
    stories: held.stories.map((s) => {
      const id = recordKey(s.id);
      return {
        id,
        slug: s.slug,
        pageUrl: publishedAt.has(id) ? pageUrl(s.slug) : null,
        status: s.status,
        onSiteNow: publishedAt.has(id),
        title: s.title,
        body: or(s.body),
        bylineName: or(s.bylineName),
        primaryFormat: s.primaryFormat,
        themes: s.themes.flatMap((t) =>
          t.name ? [{ id: t.id, name: t.name }] : [],
        ),
        media: (s.media ?? []).map((m) => ({
          format: m.format,
          bunnyVideoId: or(m.bunnyVideoId),
          thumbnailUrl: urls.thumbnailUrl(m.bunnyVideoId, m.thumbnailPath),
          // No player link: Bunny's player refuses a link opened outside a web page.
          // C1: the video as a file, where Bunny made an MP4 copy (never the upload itself).
          mp4Url: m.bunnyVideoId
            ? urls.mp4Url(
                m.bunnyVideoId,
                mp4Heights.get(m.bunnyVideoId) ?? null,
              )
            : null,
          width: or(m.width),
          height: or(m.height),
          durationSeconds: or(m.durationSeconds),
          processing: or(m.processing),
        })),
        image: s.image
          ? {
              // The person's own picture: the database keeps every story's image.path in that
              // story's own folder (fn::media::own_image), so this can't sign anyone else's file.
              url: urls.imageUrl(s.image.path),
              width: s.image.width,
              height: s.image.height,
            }
          : null,
        rejectionFeedback: or(s.rejectionFeedback),
        statusHistory: historyOf(id),
        createdAt: iso(s.createdAt) as string,
        updatedAt: iso(s.updatedAt) as string,
        submittedAt: iso(s.submittedAt),
        approvedAt: iso(s.approvedAt),
        publishedAt: iso(publishedAt.get(id)),
        deletesAt: iso(s.deletesAt),
        socialMediaSharingConsent: agreementOf(s.sharingVersion, s.sharingAt),
      };
    }),
    agreements: {
      termsOfUse: agreementOf(held.user?.termsVersion, held.user?.termsAt),
      testimonyConsent: agreementOf(
        held.user?.testimonyVersion,
        held.user?.testimonyAt,
      ),
      sharingPrinciples: agreementOf(
        held.user?.principlesVersion,
        held.user?.principlesAt,
      ),
    },
    favourites: held.hearts.map((h) => ({
      storyId: h.story,
      heartedAt: iso(h.createdAt) as string,
      pageUrl: heartedPage.get(h.story) ?? null,
    })),
    limits: {
      trusted: limits?.trusted === true,
      overrides: limits
        ? {
            openDraftsMax: or(limits.openDraftsMax),
            submissionsPer7Days: or(limits.submissionsPer7Days),
            uploadRequestsPerHour: or(limits.uploadRequestsPerHour),
            uploadsPer7Days: or(limits.uploadsPer7Days),
          }
        : null,
      overridesChangedAt: iso(limits?.updatedAt),
      // Every limit named, null where none applies (the database leaves those out).
      effective: Object.fromEntries(
        EFFECTIVE_LIMITS.map((k) => {
          const v = held.effective[k];
          return [k, typeof v === 'number' ? v : null];
        }),
      ),
    },
    submissions: held.submissions.map((s) => ({ at: iso(s.at) as string })),
    recentUploads: held.recentUploads.map((u) => ({
      at: iso(u.at) as string,
      format: u.format,
    })),
    // A file's id is the Bunny video's id, or a picture's path in the images zone.
    uploads: held.uploads.map((u) => ({
      bunnyVideoId: u.format === 'image' ? null : u.id,
      imagePath: u.format === 'image' ? u.id : null,
      storyId: u.story,
      format: u.format,
      contentType: u.contentType,
      sizeBytes: u.sizeBytes,
      durationSeconds: or(u.durationSeconds),
      requestedAt: iso(u.at) as string,
      renewedAt: iso(u.renewedAt),
      transcript: or(u.transcript),
    })),
    requestKeys: held.keys.map((k) => ({
      key: k.key,
      status: k.status,
      expiresAt: iso(k.expiresAt) as string,
    })),
  };
}
