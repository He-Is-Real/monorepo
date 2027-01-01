# Moderation

Who: Moderator, Admin, Signed-in person (a story's owner), the system.
Data: `docs/db-permissions.md#stories-schema-04-storiessurql`
Next id: REQ-MOD-192

## Contents

- Story states and the status log
- Who moderates
- The moderators' list
- The review page
- Decisions
- Overturning a decision
- Admin delete
- Media before approval
- Unusable files and retries
- Media processing
- Not offered

## Story states and the status log

- **REQ-MOD-001** A story is in one of five states: editing (a draft never sent, or one sent back), pending (waiting for review), approved, hidden (approved, but off the site while its media is fixed, or hidden by a Moderator) and rejected. [J-2026-11-11-MOD]
- **REQ-MOD-002** There is no "in review" state: a Moderator or Admin decides straight from pending. [J-2026-11-11-MOD]
- **REQ-MOD-003** When a story takes a step, the system adds a status-log entry saying what happened (its action), the state it left the story in, who made it (the owner, a Moderator or Admin, or the system), when, and which edit of the story it was about. [R6]
- **REQ-MOD-004** While the story exists, its status-log entries are never edited or deleted (the one exception: REQ-DAT-033). [R6]
- **REQ-MOD-005** A story's state is that of its newest status-log entry that moved it; a story with none is a draft. [R6]
- **REQ-MOD-006** The system allows each step only to its own people: the owner sends (from editing) and starts editing with Edit (from pending, approved or hidden). [R6]
- **REQ-MOD-007** A Moderator or Admin approves, sends back or rejects a pending story, and hides an approved one. [R6]
- **REQ-MOD-148** No step other than those in REQ-MOD-006 to REQ-MOD-008 and the overturns below is possible: a rejected story is never hidden, shown again or rejected again. [OV-2]
- **REQ-MOD-008** The system hides a story and shows it again when its media breaks and works again, and sends a story back when its file can't be used, is too long (REQ-MOD-162) or is too big (REQ-MOD-180). [R6]
- **REQ-MOD-149** When the site itself hides a story, the hide records why. [J-2026-10-23-DB]
- **REQ-MOD-009** When a Moderator or Admin sends back, rejects or hides a story, the step needs a note; a Moderator's or Admin's entry can carry a note to the owner. [R6]
- **REQ-MOD-010** When a sent story gets a new video or audio file or a new picture while it is being edited, the system adds a history-only entry that leaves its state unchanged. [M3-7]
- **REQ-MOD-011** When the owner changes a sent story's title, body or themes, the system adds one "words changed" entry per round of editing, however many saves, and none if nothing changed. [M3-7]
- **REQ-MOD-014** When a Moderator or Admin makes a status entry (approve, send back, reject, take down, show again, put back in the waiting list, approve anyway), the system records their email from their verified sign-in. [EM-1]
  Why: to show which staff member took which action.
- **REQ-MOD-015** The review page's history shows that email to Moderators and Admins ("Approved by …"); it can't be blocked. [EM-1]
- **REQ-MOD-016** Where a staff member made a step, the owner's pages say "our team" and "Download my data" says "a moderator". [EM-1]

## Who moderates

- **REQ-MOD-018** The staff menu shows "Moderation", "AI check", "AI Test Dataset" and "Staff" to Moderators and Admins; the other staff pages are for Admins only. [J-2027-01-01c]
- **REQ-MOD-019** Every moderation request from anyone below Moderator is refused. [G24]
- **REQ-MOD-020** Moderators and Admins may decide on their own stories. [J-2026-11-11-MODb]
- **REQ-MOD-021** Any Moderator or Admin can decide any story waiting for review: there is no pick-up locking, escalation or assignment. [J-2026-11-11-MOD]
- **REQ-MOD-022** Moderators see the byline the owner chose, never the owner's name, email, account id or join date. The cause of an unforeseen error may, rarely, show one (REQ-ERR-032). [MDF2]

## The moderators' list

- **REQ-MOD-023** At `/moderation`, Moderators and Admins see one list of every story that is not on the site, one state at a time or all at once: waiting for review, processing or on cooldown (REQ-MOD-170), being edited, taken down and rejected. [J-2026-12-29i]
- **REQ-MOD-024** "Being edited" holds stories a Moderator sent back or whose owner pressed Edit; "Taken down" holds stories a Moderator took down or the site took off while their video or audio can't play. [MD-3]
- **REQ-MOD-025** Admins also see drafts never sent; Moderators never see them, on the list or by a story's address. [MD-3]
  Why: lets Admins see people who might be preparing spam or other harmful activity.
- **REQ-MOD-026** The states are tabs across the top, in this order: Waiting for review, Processing / cooldown, Being edited, Taken down, Rejected, (Admins only) Drafts never sent, and All. [J-2026-12-29i]
- **REQ-MOD-027** Each tab shows how many stories its state holds, whatever the filters; a Moderator is never told how many drafts there are. [MQ-1]
- **REQ-MOD-028** The list opens on the "Waiting for review" tab. [MD-4]
- **REQ-MOD-029** The side panel holds a title search (ignoring capitals), the sort, the format and the themes; the search, format and themes together narrow the list. [MQ-1]
- **REQ-MOD-030** The format and theme filters work exactly as browse's, with browse's own controls and one shared filter definition, so a change to how browse filters changes the moderation list too. [OQ-2]
- **REQ-MOD-141** The sort uses browse's own radio buttons. [J-2026-11-20-BRW]
- **REQ-MOD-142** The title search uses browse's own search box. [RQ-32]
- **REQ-MOD-031** The format filter takes one format at a time (All formats, Video, Audio or Written), each showing how many of this tab's stories it holds with the search and theme applied. [OQ-2]
- **REQ-MOD-033** A chosen theme that has been deleted filters nothing. [OQ-2]
- **REQ-MOD-034** "Clear filters" takes off the search, format and themes; the tab and the sort stay. [MQ-1]
- **REQ-MOD-035** On the moderators' list, filter and sort choices made quickly one after another all count. [MQ-1]
- **REQ-MOD-036** The sorts are Oldest first (the default, by when the story entered its state), Newest first, and Recently changed (by when the story last changed, newest first). [MQ-1]
- **REQ-MOD-038** Each line shows the title with a format icon (opening the review page), the state with what put it there, its themes, the time in this state, when it was sent and when it last changed; 20 at a time with "Show more". [MQ-1]
- **REQ-MOD-039** The time column is called "Waiting" on "Waiting for review" and "In this state" on the other tabs. [OQ-2]
- **REQ-MOD-040** Only on a story whose state is "Waiting for review", there and on "All", the time turns orange after 2 days. [J-2026-12-29i]
- **REQ-MOD-136** Only on a story whose state is "Waiting for review", there and on "All", the time turns red after 7 days. [J-2026-12-29i]
- **REQ-MOD-041** The counts and times are as of when the list loaded (opening the page, a tab or a filter); nothing updates live. [OQ-2]
- **REQ-MOD-042** On screens 1280 px and wider, the page's content is up to 1480 px wide (the side panel and a list column of at most 1200 px), centred like Consent & legal; no column is wider than 1200 px. [OQ-4]
- **REQ-MOD-043** A theme tag, state badge or column heading wraps between its words, never inside a word that fits in the room there is; a longer word breaks, so nothing overflows. [J-2026-12-29g]
- **REQ-MOD-044** Below 1280 px the tabs scroll sideways, the side panel folds into a "Filters and sort (N)" button (N = the filters on), and each story is a small card: title with format icon, themes and time. [MQ-1]
- **REQ-MOD-160** When a waiting story's transcript couldn't be made (our side gave up, or there was no speech), the list shows "The transcript couldn't be made: only an Admin can approve" on it; never while it is being made, and "a problem on our side" instead when both apply. [TC22]
  Why: the site doesn't try again by itself, so an Admin sees which stories need them.
- **REQ-MOD-170** While a waiting story can't be approved yet (REQ-MOD-086, REQ-MOD-088, REQ-MOD-090, REQ-MOD-152, REQ-MOD-155, REQ-TRN-015), it is under "Processing / cooldown", not "Waiting for review". It moves by itself on the next load after its last wait ends. [J-2026-12-29f]
- **REQ-MOD-171** A waiting story with "a problem on our side", or whose transcript couldn't be made, stays under "Waiting for review", whatever else it waits for. [J-2026-12-29f]
  Why: a person has to act on it.
- **REQ-MOD-172** Each line under "Processing / cooldown" says what the story waits for: "Can be approved from 14:20" while its upload link's wait runs, else "Video being processed", else "Transcript being made". [J-2026-12-29f]
- **REQ-MOD-173** A Moderator opens a story under "Processing / cooldown" as any waiting one, and can send it back or reject it; Approve is refused until its waits end. [J-2026-12-29f]
- **REQ-MOD-174** "All" holds every story the person's other tabs hold, each once, with the state, reason and marks it has on its own tab. On a small screen its cards show the state too. [J-2026-12-29i]
- **REQ-MOD-175** The count on "All" is the sum of the other tabs' counts that the person sees, so a Moderator's leaves out drafts never sent. [J-2026-12-29i]

## The review page

- **REQ-MOD-045** At `/moderation/{id}`, a Moderator or Admin sees the story as the public would, built from the public story page's parts (player or picture, title, byline, themes, words), with the player's playback-speed menu on. [J-2026-11-09-MOD]
- **REQ-MOD-046** Below the story come the decisions the Moderator can make, then the story's history as a timeline, oldest first. [M3-7]
- **REQ-MOD-047** Each timeline step shows what happened, whether the owner, a Moderator (by email) or the system made it, when, and any note a Moderator left. [EM-1]
  Example: sent, sent again, sent back with the note, taken down to edit, approved, rejected, taken down with the reason, shown again, a new file or picture, words changed, a file that can't be used.
- **REQ-MOD-048** Any story on the list opens, and a published one; a draft never sent opens for Admins only. [MD-3]
- **REQ-MOD-191** On a story that was sent, the review page says above the story whether its owner allowed sharing on social media, when, and the version agreed to, which opens in place. Admins only; Moderators never see it. [J-2026-12-31]
  Why: Moderators don't need it to review a story.
- **REQ-MOD-051** Until the video host has processed a video or audio file, the page says it is still being processed instead of playing it. [J-2026-11-09-MOD]
- **REQ-MOD-188** While the list has a story under "Processing / cooldown" (REQ-MOD-170), its review page says "Processing / cooldown", and a warning before the story starts "This story can't be approved yet." [J-2026-12-29m]
- **REQ-MOD-189** That warning gives the list's reason (REQ-MOD-172) as a sentence: "It can be approved from 14:20.", "Its video is being processed." or "Its transcript is being made." It includes REQ-MOD-051's words when both are about the same file. [J-2026-12-29m]
- **REQ-MOD-190** When the wait ends while the review page is open, the page's next check (REQ-MOD-052) takes the warning away by itself, also when the story changed meanwhile (REQ-MOD-052); a note being typed stays as it is. [J-2026-12-29m]
- **REQ-MOD-052** While a review page is open, it checks every minute, and when the tab comes back into view, whether the story changed; if so it says "This story changed while you had it open." with "Reload to see it". [J-2026-11-10-MOD]
- **REQ-MOD-053** After that notice the decision buttons stay disabled until the Moderator reloads; the page never replaces itself, so a note being typed stays in its box. [J-2026-11-10-MOD]
- **REQ-MOD-054** When the system sends a story back because its file can't be used, it moves from "Waiting for review" to "Being edited". Its history shows "Sent back automatically: the video couldn't be processed" ("the recording" for audio). [J-2026-11-10-MOD]

## Decisions

- **REQ-MOD-055** On a waiting story, a Moderator or Admin chooses Approve, Send back or Reject. [J-2026-11-11-MOD]
- **REQ-MOD-056** Send back and Reject need a note of 1 to 2,000 characters, written pastorally. [J-2026-11-11-MOD]
- **REQ-MOD-057** On a published story, a Moderator or Admin can Take down with a required reason. [G5]
- **REQ-MOD-058** After a take-down, the owner reads the reason under "What our team said", like a sent-back note. [MD-2]
- **REQ-MOD-060** When a signed-in Moderator or Admin views a published story on the public site, they see "Take down" under it, which opens the review page's take-down form (reason required) and takes the story off the same way. [MD-1]
- **REQ-MOD-062** When two Moderators decide the same story at once, the first decision wins; the second is refused, and their page says "Another moderator has already decided this story" and refreshes. [D-1]
- **REQ-MOD-063** A decision counts only for the story as the page showed it, its latest step and its files, not its edit number: background work on a file doesn't refuse it, and a story whose files changed since is refused. [G14]
- **REQ-MOD-064** When a story moved on since the page opened (another Moderator decided first, or the owner pressed Edit), the decision is refused, the page says so and refreshes. [G14]
- **REQ-MOD-065** When a decision is refused, the page says why in plain words, never with a code. [J-2026-11-09-MODb]
  Example: "The video is still being processed. You can approve it from 14:05."
- **REQ-MOD-066** After each decision the page confirms it and shows the story as it now is. [OV-1]
- **REQ-MOD-145** Approving a story publishes it at once, and a hide takes it off the site at once. [R11]

## Overturning a decision

- **REQ-MOD-068** On a taken-down story, whoever took it down (a Moderator, or the site while its video or audio can't play), a Moderator or Admin chooses Show again, Send back (with a note) or Reject (with a note). [OV-2]
- **REQ-MOD-070** For a story the site took down, Show again waits until its video plays again. [OV-2]
- **REQ-MOD-071** On a rejected story, a Moderator or Admin chooses Approve (publish it), Send back (with a note) or "Put back in the waiting list". [OV-1]
- **REQ-MOD-072** "Put back in the waiting list" returns the story to "Waiting for review" unchanged, with no note, as its own step in the history, for any Moderator to decide again. REQ-MOD-167 is the one exception. [OV-1]
- **REQ-MOD-073** Approving a rejected story runs every check a first approval does (the media, the picture at the video host, the owner's story consent); Approve anyway stays Admin only. [OV-1]
- **REQ-MOD-075** When a decision is overturned, the owner sees the new state and only the latest note, as with any decision, and no email is sent. [OV-4]
- **REQ-MOD-076** A re-approved story keeps its place in newest first (REQ-BRW-088); a story rejected while waiting was never published, so it is published the day it is approved. [OV-5]
- **REQ-MOD-077** A decision can be overturned any number of times, any time until the story is deleted. [OV-6]

## Admin delete

- **REQ-MOD-079** On the review page of a story in any state they can open, an Admin has Delete, after one "This can't be undone" question, as for the owner's Delete. [P1-11]
- **REQ-MOD-084** The owner isn't told of an Admin's Delete, beyond the story leaving My submissions. [P1-11]
- **REQ-MOD-085** An Admin's Delete doesn't check what the Admin saw: the story goes even if it changed since the page opened; a story already gone answers that it wasn't found. [DEL-3]

## Media before approval

- **REQ-MOD-086** A story can't be approved until every upload is processed and its size and length are known. [M1-A2]
- **REQ-MOD-146** A story can't be approved unless the person who sent it has agreed to a testimony consent, of any version. [J-2026-11-01-DB]
- **REQ-MOD-152** A video story can't be approved until the picture shown for its video is the story's current picture. [J-2026-11-06-SHR]
- **REQ-MOD-165** A video story with no picture can't be approved until the video host's own frame is recorded for it; Approve anyway doesn't skip this. [TL2]
- **REQ-MOD-155** An audio story counts as ready, and can be approved, only once its picture video is ready and made from the story's current picture. [DEC-1B]
- **REQ-MOD-088** While the story's video, audio file or picture could still be replaced through its upload link, a Moderator can't approve, and is told the time from which they can. [DEC-5]
  Why: what the Moderator watched is what gets published.
- **REQ-MOD-089** A Moderator can approve a story only once, for each of its files, 10 minutes plus that format's longest upload time have passed since its last upload link was given out; changing that time later doesn't shorten a wait already running. [MA4]
- **REQ-MOD-161** A video or audio file's upload link ends when a Moderator can first approve the file (REQ-MOD-089); a picture's upload link ends 10 minutes after it was given out. [MA4]
- **REQ-MOD-090** While the system is still working on the story's files (for example an audio story's new picture video still being made), a Moderator can't approve: "media still being processed". [J6]
- **REQ-MOD-091** An Admin may Approve anyway while the media is still being processed, has no transcript (REQ-TRN-015) or could still be replaced through its upload link; the approval records that they skipped the wait. [MA4]
- **REQ-MOD-092** Approve anyway ("Show anyway" on a taken-down story) is offered only to an Admin, after Approve or Show again was refused for a wait REQ-MOD-091 names; for the upload link's wait it also says the file could still be replaced until the time shown. [MA4]
- **REQ-MOD-093** The waits, the transcript's too (REQ-TRN-015), hold for a Moderator's Show again too; the system hiding a story and showing it again when its media breaks and works again never waits. [DEC-5]
- **REQ-MOD-094** When a Moderator approves a video story (Approve or Approve anyway) or shows a hidden one again (Show again, also anyway), the site asks the video host which picture file it shows and compares it with the one recorded for the story. [TL2]
  Why: a picture from an earlier send that timed out, or from another tab, can still reach the video host later.
- **REQ-MOD-095** The video host picture check does not apply to an audio story's picture video. [TL2]
- **REQ-MOD-096** If the pictures differ, or none was recorded, the story isn't approved (a hidden one stays hidden) and the Moderator reads "The picture changed at Bunny. Send it back so the person sends again."; Approve anyway can't get past it. [RE-3]
- **REQ-MOD-097** If the video host can't answer the checks of the story's files within 10 seconds, the story isn't approved or shown, and the page says which file couldn't be checked and why (REQ-ERR-051). [MDF2]
- **REQ-MOD-158** When a Moderator approves a story or shows one again, anyway or not, the site checks the story's files at the video host, and refuses if it then holds another file than the review page showed, or is still processing it. The page says the story changed, and refreshes. [SB43]
  Why: what the Moderator saw is what gets published.
- **REQ-MOD-159** When the review page opens while the video host can't name a file it shows, the page still opens, and approving or showing the story again is refused until the page has read it again. [SB43]
- **REQ-MOD-098** When an approved story's media breaks, the system hides it, not un-approves it, and it comes back on its own when the same files work again. [D60]
- **REQ-MOD-099** The approval records which video or audio file and which picture the Moderator reviewed; the story shows again only while it points at both, so after a new video or picture it stays hidden until a Moderator looks. [R12]
- **REQ-MOD-150** When a published story's files stop being ready, or stop being the files that were reviewed, the site hides the story in that same moment. [J-2026-10-23-DB]

## Unusable files and retries

- **REQ-MOD-100** When the video host reports "failed to process" for a story's file, the owner is told at once; there is no automatic re-encode. [RE-1]
- **REQ-MOD-102** At that same moment, the system sends a story that is waiting for review, published, or off the site back to its owner with a "file unusable" history step: "Needs a new file". [G2]
- **REQ-MOD-162** When the video host reports a length over the owner's limit in force then, the system sends a story that is waiting for review back to its owner. A published or hidden story is never sent back for its length. [TL1]
- **REQ-MOD-166** When the video host reports such a length for a rejected story's file, the file can't be used but the story stays rejected. Nobody can approve it, and Approve anyway doesn't skip this. [TL1]
- **REQ-MOD-167** When a Moderator or Admin puts a rejected story back in the waiting list and its file can't be used or is too long, the system sends it back to its owner at once, with why (REQ-MOD-163). [TL1]
- **REQ-MOD-163** A story sent back automatically records why, "unreadable", "too long" or "too big" (REQ-MOD-182), for its owner and Moderators. For too long, its history shows "Sent back automatically: the video is longer than we can take" ("the recording" for audio). [TL1]
- **REQ-MOD-164** A file found too long stays unusable, whatever the video host reports later: the owner can send the story again only with another file. [TL1]
- **REQ-MOD-180** When the video host has processed an uploaded video or audio file, its real size is saved. If it is over the owner's limit for that format in force then, a story waiting for review goes back to its owner; a published or hidden one never does for this. [RM1]
- **REQ-MOD-181** When a rejected story's file is found too big, the story stays rejected and nobody can approve it. Put back in the waiting list, it goes back to its owner at once. [RM1]
- **REQ-MOD-182** A story sent back for its file's size records "too big", and its history shows "Sent back automatically: the video is bigger than we can take" ("the recording" for audio). [RM1]
- **REQ-MOD-183** A file found too big stays unusable, whatever the video host reports later: the owner can send the story again only with another file. [RM1]
- **REQ-MOD-184** A file that is both too big and too long is called too big. [RM1]
- **REQ-MOD-185** When the video host gives no real size for an uploaded file, the file doesn't count as processed: the check is tried three times, then again as REQ-MOD-107 says. [RM1]
- **REQ-MOD-186** When putting a rejected story back in the waiting list sends it to its owner at once (REQ-MOD-167), the page confirms it in the history's words: "Sent back automatically: the video is longer than we can take", or the reason that applies. [RM3]
- **REQ-MOD-187** Moderators see a story the system sent back labelled "Sent back automatically: its file can't be used". [RM3]
- **REQ-MOD-105** When a picture video made on the site's default background, with no picture, can't be used, the owner is told it was their recording. [G17]
- **REQ-MOD-106** Every other give-up counts as a problem on our side, never the owner's fault, including a video the video host has lost. [P1a-4]
- **REQ-MOD-107** For a story waiting for review whose newest check gave up, the nightly clean-up checks its file again, for up to 3 nights. [P1-9]
- **REQ-MOD-168** When a story REQ-MOD-107 or REQ-MOD-109 covers still has its file being processed over 4 hours after the last check ended, the nightly clean-up checks it again, each night until the video host has finished. These checks don't count towards the 3 nights. [J-2026-12-29e]
- **REQ-MOD-108** After those 3 nights, the moderators' list shows "Can't be reviewed yet: a problem on our side" on the story, an error line is logged for a developer, and the owner keeps seeing "Waiting for review". [P1-9]
- **REQ-MOD-109** The same nightly retry covers a published story the site took off itself (for example while the video host has lost its video), never one a Moderator hid: up to 3 nights, then it stays off the site. [P1-5]
- **REQ-MOD-110** After those 3 nights the owner keeps seeing "We're fixing your video", and the moderators' list shows "A problem on our side" on the story. [P1-5]
- **REQ-MOD-111** While a story waits for review or is off the site because the site took it off, its 3 nightly retries are counted once and never start again. [P1-3]
- **REQ-MOD-114** A new file the owner uploads starts with its own 3 nightly retries. [P1-9]

## Media processing

- **REQ-MOD-143** While the machine that processes media is off, its work waits for up to 31 days, held in London. [D78]
- **REQ-MOD-156** The media work runs on the machine that processes media, with a job's files only in memory and removed when the job ends. [RQ-95]
- **REQ-MOD-131** When a story stops using a picture, or a video that could not be deleted at once, the nightly clean-up deletes it from the video host once no upload link for it can still be used. [R12]

## Not offered

- **REQ-MOD-133** There is no appeal process. [G20]
- **REQ-MOD-157** A rejected story shows its owner no email address and no link to Contact, and the note form doesn't suggest one. [MA1]
  Why: people who write to us look for the Contact page on purpose, so the support inbox isn't flooded.
- **REQ-MOD-134** Distressing stories carry no content notes. [G19]
- **REQ-MOD-135** The owner gets no "your story has news" banner. [G25]
- **REQ-MOD-137** There are no speed statistics per Moderator. [G25]
