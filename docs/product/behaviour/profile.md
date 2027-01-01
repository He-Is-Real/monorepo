# My submissions and My profile, edit and delete

Who: Signed-in person, Moderator, the system.
Data: `docs/db-permissions.md#person-linked-tables`
Next id: REQ-PRO-051

## The two pages

- **REQ-PRO-044** My submissions is its own page, at `/my-submissions`. It is never cached or indexed, and a signed-out visitor is asked to sign in and comes back to it. [J-2026-12-29n]
- **REQ-PRO-045** My profile holds the person's account, "Your consent" and "Your data", and lists no stories. "Your data" links to My submissions. [J-2026-12-30]
- **REQ-PRO-048** "Your consent" on My profile says which version of the testimony consent, the sharing principles and the terms of use the Signed-in person agreed to, and when, each with that version to read. [SP1]
- **REQ-PRO-046** The account menu has "My submissions" and then "My profile", each with an icon. The links back from a story's preview lead to My submissions. [J-2026-12-29n]
- **REQ-PRO-047** An old link to the stories on My profile (`/account#my-submissions`) goes on to My submissions as My profile opens. [J-2026-12-29n]

## My submissions

- **REQ-PRO-001** My submissions lists the Signed-in person's stories, each with its status in plain words: "Draft", "Being edited", "Sent back", "Waiting for review", "Published", "Not on the site right now", "Taken down by our team" and "Not accepted". [J-2026-11-11-PRO]
  Example: "Draft" is a story never sent; "Being edited" is one taken down with Edit.
- **REQ-PRO-002** A "Sent back" story shows the moderator's note under "What our team said"; a "Not accepted" story shows the moderator's note too. [J-2026-11-11-PRO]
- **REQ-PRO-003** When the site took a video or audio story off itself while its media is fixed, its owner sees "Not on the site right now" and "We're fixing your video. It will be back by itself." [G2]
- **REQ-PRO-004** When a Moderator took a story down, its owner sees "Taken down by our team" with the reason under "What our team said", never "back by itself". [MD-2]
- **REQ-PRO-005** Drafts and stories being edited or sent back have "Continue" ("Continue editing" once sent before), and each says the date after which the nightly clean-up deletes it if nobody touches it; each rejected story says the date the nightly clean-up deletes it. [G3]
- **REQ-PRO-006** Every story that isn't on the site has "Preview", the person's own "see it as others will" page; a published one has "View" instead. [J-2026-11-10-PRO]
- **REQ-PRO-049** Each story that was sent says whether its owner allowed sharing on social media, and if so when, with the consent version they agreed to opening in place. [J-2026-12-31]

## Needs a new file

- **REQ-PRO-007** A story sent back with a video or audio file the video host couldn't read says "We couldn't read your video file. Please try uploading it again. If that doesn't work, export it as an MP4 and upload that." and has "Upload another file". [RM3]
  Example: for audio it says "your recording file" and "an MP3".
- **REQ-PRO-039** For a file that is too long, My submissions, the upload step and "Review and submit" say "Your video is longer than we can take. Trim it to 15 minutes or less, then upload it again." instead ("Your recording" for audio). [RM3]
- **REQ-PRO-040** For a file that is too big, the same places say "Your video is bigger than we can take. Make it 4 GB or less, for example by exporting it at 1080p, then upload it again." [RM3]
  Example: for audio it says "Your recording" and "as an MP3".
- **REQ-PRO-041** The limit in REQ-PRO-039 and REQ-PRO-040 is the one in force for that person and format. [RM3]
- **REQ-PRO-042** The reason shows whoever sent the story back: when a Moderator did, it shows beside the note under "What our team said". [RM3]
- **REQ-PRO-043** Nothing about a story the system sent back says or implies that a Moderator sent it back or will review it. [RM3]
- **REQ-PRO-008** When it was an audio story's picture video that failed, the story says "We couldn't use your picture. Please upload your recording again, and a picture if you like." with "Upload your recording again". [P1-6]
- **REQ-PRO-009** That button opens the story at its upload, which says the same until a new file is in, then "Thanks, your new file is in. Send it when you're ready."; the person replaces the file with the usual upload and sends it again. [J-2026-11-10-PRO]
- **REQ-PRO-010** "Your new file is in" needs an upload after the failure: a file the tab uploaded before it was judged unusable doesn't count. [J-2026-11-10-PRO]
- **REQ-PRO-012** Once a new file is on a story the site sent back for its file, My submissions shows "Ready to send again", "Thanks, your new file is in. Send it when you're ready." and "Send again", which opens the story to send it. [P1-1]

## Edit

- **REQ-PRO-014** A story waiting for review, published or not on the site right now can be edited; pressing Edit takes it down at once, asking first when it is published, as it leaves the public site. [ED-1]
- **REQ-PRO-015** Edit opens the story in the share flow, where everything can change: words, themes, video or audio, picture. [M3-6]
- **REQ-PRO-016** An edited story goes back to Moderators only when the person sends it again, and back on the site only once a Moderator approves it. [ED-1]
- **REQ-PRO-017** An edited story keeps its hearts. [ED-1]
- **REQ-PRO-020** Until a story is first approved, its address follows its title; from its first approval on, its address never changes, even when its title does. [J-2026-11-12-PRO]

## Delete

- **REQ-PRO-021** A Signed-in person can delete their own story in any state, after one "This can't be undone" question. [ED-3]
- **REQ-PRO-022** Deleting a story deletes its videos, pictures, transcripts and captions and everyone's hearts on it, and takes it off the site at once. [ED-3]
- **REQ-PRO-023** When a story is deleted, its videos and pictures are deleted at the outside services at once, waiting at most 8 seconds; if one fails or is still busy then, the delete still succeeds and the nightly clean-up removes them. [OD-1]
- **REQ-PRO-024** Delete my account is the one account-wide withdrawal: the page says what goes and what stays and asks the person to type "delete". [D82]
- **REQ-PRO-026** What is left of a deleted account is marked deleted, with no date and no reason. [DB2-R3]
- **REQ-PRO-027** Deleting the person in the sign-in service's own dashboard does the same as Delete my account. [D82]

## Download my data

- **REQ-PRO-028** Download my data gives one plainly explained file of everything we hold about the Signed-in person except AI check ratings (REQ-PRO-050): their stories in every status, what they agreed to and when, their hearts, their limits, their recent submissions and uploads and their sign-in details from the sign-in service. [RQ-52]
- **REQ-PRO-050** The person who sent a story never sees the AI check's rating of it, on the site or in Download my data. The rating is deleted with the story. (planned) [AIM-8]
- **REQ-PRO-037** The file is structured JSON, and every link in it is a full link made when the file is built, so nobody has to piece the data together. [RQ-52]
- **REQ-PRO-038** Each of the person's stories and each story they hearted comes with the full link to its page on the site while that story is public. A video or audio file's only link is its MP4 link (REQ-PRO-033), with its story and not under uploads. [ASF2]
  Why: the video host's player refuses a link opened outside a web page.
- **REQ-PRO-029** The file holds each story's whole status history: their own sends and edits, moderators' decisions with their comments, signed as REQ-MOD-016 says, never with who made them, and the site's own hides and shows while a video can't play. [R6]
- **REQ-PRO-030** On their own sends, the file holds the IP address they sent from while it is still kept. [BL-4]
- **REQ-PRO-031** On their own sends, the file holds the email they sent it with. [EM-1]
- **REQ-PRO-032** Videos, audio and pictures come as links that last 7 days, in dev and production. [G16]
  Why: this is the named exception to the one-hour rule for links to files that aren't public (REQ-ACS-018).
- **REQ-PRO-033** Each story's video or audio has a link to download it as an MP4 file, a copy the video host makes when it encodes the video, not the original upload the video host keeps. [J-2026-11-06-PRO]
- **REQ-PRO-034** A video encoded before MP4 copies were turned on has no MP4 copy, and the file says so. [J-2026-11-06-PRO]
- **REQ-PRO-035** The file says what it leaves out: who moderated, the AI check's numbers, the sign-in service's sessions and devices, and anyone else's data. [AIC-4]
- **REQ-PRO-036** When the sign-in service, or the video host asked which MP4 copies the person's videos have, can't answer, there is no file rather than a partial one. [RQ-54]
