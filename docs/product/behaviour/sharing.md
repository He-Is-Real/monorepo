# Sharing a story

Who: Signed-in person (sharing their own story and its files), Admin (limits), Moderator, the system.
Data: `docs/db-permissions.md`.
Next id: REQ-SHR-206

## Contents

- When sharing opens
- Story types
- The share page's steps
- Review and submit
- Drafts and autosave
- Limits
- Uploading files
- Recording in the browser
- Upload limits
- Pictures
- Checking a picture on send
- A video's thumbnail
- A video's picture at the video host
- An audio story's picture video
- Attached files on the page
- Media storage

## When sharing opens

- **REQ-SHR-125** Public submissions open only once confirmation emails work, so nobody shares a story without a confirmation. [D95]

## Story types

- **REQ-SHR-001** Every story has a title and at most one text, its body. It is one of three types: written (a body, with an optional picture), video (one video, with an optional body) or audio (one audio file, with an optional body). [BWF1]
- **REQ-SHR-126** A story's video is one uploaded to us; linking a YouTube video is a later feature. [D8]
- **REQ-SHR-127** A written story needs text that is not blank and has no video or audio; it may have a picture. [D53]
- **REQ-SHR-128** From the moment it is sent, a video or audio story has exactly one file of its own kind. [D53]
- **REQ-SHR-002** When a Signed-in person shares a story, they choose the name shown on it, an optional first name; a story without one shows "Anonymous". [J-2026-10-25-SHR]

## The share page's steps

- **REQ-SHR-003** The share page goes: choose the type, the testimony consent and the sharing principles (only those the person has not agreed to the latest of), preparation prompts, write (or title, then upload), details (optional first name, themes), review (with the optional social media box), then "waiting for review". [SP1]
- **REQ-SHR-192** A video or audio story's title has its own step, "Title", before the upload step. A draft opens at the upload step, or at the Title step when it has no title. [J-2026-12-29k]
- **REQ-SHR-204** The button that leaves "Prepare your story" for the Title step says "Continue". [TF2]
- **REQ-SHR-193** On the Title step, Continue is greyed out until the box shows more than spaces, also while a phone's keyboard is still composing a word. Nothing on the upload step is greyed out for lack of a title. [J-2026-12-29k]
- **REQ-SHR-194** Whenever the Title step is open, its box has the theme's teal edge and a soft ring around it, before the person presses it, in the dark and light theme. Keyboard focus adds an outline. [J-2026-12-29k]
- **REQ-SHR-195** When a story's title is gone while its upload step is open, no upload starts and the page says to give it one on the Title step. [J-2026-12-29k]
- **REQ-SHR-174** The details step's box for a video or audio story's body is labelled "Your story (optional)", and "Review and submit" names its row "Your story". A written story has no such box. [BWF7]
- **REQ-SHR-004** The preparation prompts are guidance only and are never stored. [J-2026-10-25-SHR]
- **REQ-SHR-005** When the person presses an earlier step in the steps at the top of the share page, it opens at once, with nothing lost (drafts save as the person goes). [J-2026-11-10-SHR]
- **REQ-SHR-006** A later step opens only once every step before it would pass its own Continue; otherwise the page stops at the first step that still needs something and shows that step's usual message. [J-2026-11-10-SHR]
- **REQ-SHR-007** The later steps at the top open once a story is started or a draft is carried on. [J-2026-11-10-SHR]
- **REQ-SHR-164** When the person presses "Share my …" on the share page's first step, a new story of that type starts, even while a draft is open; that draft is saved and stays under "Your drafts", carried on only by its "Continue". [BR24]
- **REQ-SHR-008** When the person chooses a later step while the story is saving, the page decides again once it has saved, from what is on screen then; if they chose another file meanwhile, they stay on the upload step with its usual message. [J-2026-11-10-SHR]
- **REQ-SHR-010** After the person sends a story for review, the page promises no email and says "Every story is reviewed before it goes on the site". [J-2026-10-28-SHRb]
- **REQ-SHR-011** When a theme the person picked is deleted while they are sharing, submit asks them to choose again. [A7]

## Review and submit

- **REQ-SHR-012** Once the video host has processed the story's video or audio file, the review step plays it in the video host's player, beside the picture. [J-2026-11-10-SHRb]
- **REQ-SHR-013** Until the video host has processed it, the file's row is one status line: a tick, the file's name (when the tab knows it) and "Uploaded. Its preview will be ready later.", with no waiting or checking again. [RP-3]
- **REQ-SHR-014** Once a story's file has arrived, the person can send the story at once, without waiting for the video host to process it; "Save Draft and Exit" works meanwhile too. [J-2026-12-29e]
- **REQ-SHR-181** Sending is refused at once when the story's file has not arrived, when the video host already says it can't read it, or when the file is already known to be over the size or length limit. [J-2026-12-29e]
- **REQ-SHR-187** When a story is sent, its file's length is the longest one known: declared, recorded or the video host's own. An audio story's length and size are its recording's, never its picture video's. [J-2026-12-29e]
- **REQ-SHR-201** A video or audio file over the person's size limit is refused twice: by the page before anything is sent, and by our server when the story is sent, by the larger of its declared size and its real size at the video host. [J-2026-12-29h]
- **REQ-SHR-202** When a story is sent and the video host gives no size for its file, the story stays a draft and the person is asked to try again. [J-2026-12-29h]
- **REQ-SHR-203** When an audio story that already has its picture video is sent, its recording's real size is judged: the saved one, else the video host's. If neither can be known because the recording is gone, the person is asked to upload it again. [RM1]
- **REQ-SHR-015** After a submission whose answer was lost, "Save Draft and Exit" first sends that same submission again: if it went through, the page shows "Thank you"; if that cannot be known yet, it confirms nothing and asks the person to try again. [RQ-83]
  Why: the person already asked to send it, and our server may still be working on it.
- **REQ-SHR-016** The review step has a link styled as an outline button with an eye icon, full width on phones, with "Opens in a new tab" under it, that opens `/account/stories/{id}/preview` in a new tab. [J-2026-11-14-SHRb]
- **REQ-SHR-017** The preview page shows the public story page's own parts, with a banner "Only you can see this preview", and no heart, share or related stories. Only the story's owner can open it. [J-2026-11-10-SHRb]
- **REQ-SHR-205** On a story that was sent, the preview page says above the story whether its owner allowed sharing on social media and when. The consent version they agreed to, or the latest one if they did not allow it, opens in place. [J-2026-12-31]
- **REQ-SHR-019** The links to the person's own video, audio and picture are signed only when that one story is read (never in the list, never publicly). [J-2026-11-10-SHRb]
- **REQ-SHR-021** "Review and submit" shows the answers as aligned rows: label, answer and its link on one line on wider screens; on phones the label and link share the top line and the answer sits under them. [RP-1]
- **REQ-SHR-022** Each link on "Review and submit" keeps its 44 px tap area and its full name, for example "Change title". [RP-1]
- **REQ-SHR-142** On "Review and submit", the social media sharing consent starts folded under "Read the sharing consent (version N)", and its box agrees "as set out in the sharing consent"; after a newer version is saved meanwhile it folds again, and opened offers the off-at-first switch showing what changed. [CL2]
- **REQ-SHR-143** When a newer sharing consent is saved while someone submits, the message ends "Tick the box again if you agree to version N, and submit.", naming the version now shown. [CL5]
- **REQ-SHR-023** On "Review and submit", a video or audio story with no body reads "None added (optional)" in grey with an "Add" link, and no themes chosen reads "None chosen" with an "Add" link. [RP-2]
- **REQ-SHR-024** On "Review and submit", the picture or thumbnail is a small picture, 120 px wide, in its row. There is no story card: the preview button (REQ-SHR-016) is the only way the step shows the result. [RP-1]

## Drafts and autosave

- **REQ-SHR-025** "Save Draft and Exit" sits right of Back on every step from writing (or the title) to review, with Continue or Submit on the far right. [J-2026-12-29k]
- **REQ-SHR-026** While a save is under way, "Save Draft and Exit" reads "Saving…" and is greyed; when ready it reads "Save Draft and Exit". Screen readers hear "Saving…" and "Draft saved". [J-2026-11-22-SHR]
- **REQ-SHR-027** Save warnings stay as text under the step: not saved yet until it can be saved, offline, a save error, or a change made in another tab; none says where unsaved words are kept. [DH10]
- **REQ-SHR-028** When the person presses "Save Draft and Exit", the page waits for the save, then goes to My submissions, where the draft is listed with "Continue". [J-2026-11-14-SHR]
- **REQ-SHR-029** Before a draft can be saved (a written story needs its title and some text, a video or audio story its title), "Save Draft and Exit" stays and says what is needed, also for text brought back after a reload. [J-2026-11-14-SHR]
- **REQ-SHR-030** "Save Draft and Exit" leaves straight away only when nothing has been typed; if the save fails, it stays and says so. [J-2026-11-14-SHR]
- **REQ-SHR-031** On "Save Draft and Exit", a picture still uploading is waited for; a video or audio upload stops, and carries on when the person comes back and chooses the same file. [J-2026-11-14-SHR]
- **REQ-SHR-032** Autosave saves the draft once a written story has a title and some text, or a video or audio story has a title, then after each pause. [D70]
- **REQ-SHR-034** Text stays in the tab until the server has it, through reloads and outages. [D70]
- **REQ-SHR-168** When a draft fails to open after its "Continue" under "Your drafts", the list stays and that draft shows the REQ-ERR-005 or REQ-ERR-001 message, or the restart countdown, with its reference; pressing "Continue" again tries again. [DH3]
- **REQ-SHR-169** When "Share my …" puts away a draft whose last changes have not reached us, they are tried again quietly, at most three tries within 10 seconds, before the new story starts. A try still waiting at 10 seconds counts as no answer. [DH4]
- **REQ-SHR-170** When those changes still fail, the new story's first step says "Your last changes to your draft haven't been saved yet.", with "Try again" and the reference. [DH4]
- **REQ-SHR-171** When the share page opens on a draft (Back, a reload, or "Continue" in My submissions), it shows "Loading…" until the draft is ready, never the first step on the way. [BFX3]
- **REQ-SHR-172** When the person presses "Share my …" while words with no draft yet are being saved, the page waits for that save, 10 seconds at most. Once saved, they are under "Your drafts" and an empty story opens. [BFX5]
- **REQ-SHR-173** When the save in REQ-SHR-172 fails or 10 seconds pass, the old words open again, and none are lost. [BFX5]
- **REQ-SHR-129** A person can start a draft only as themselves, with an existing account, after agreeing to the latest terms of use, testimony consent and sharing principles. [SP1]
- **REQ-SHR-130** Only the person can change their story's content (title, words, name, themes, picture and file), and only while it is in editing; staff and the system never change it, apart from an audio story's picture video (REQ-SHR-106) and a theme an Admin renames or deletes (REQ-ADM-036). [D41]

## Limits

- **REQ-SHR-035** An Admin can change each limit on stories and uploads, except REQ-SHR-131's; the numbers given are the values in force. [D112]
- **REQ-SHR-131** A story's text is never over 50,000 characters and it never has more than 20 themes, whatever the settings. [PR-118]
- **REQ-SHR-132** When an Admin changes a limit, only the one save already in progress may finish under the old value; every later save uses the new one. [PR-118]
- **REQ-SHR-036** A written story's body is 200 to 10,000 characters; a video or audio story's body has no minimum and is at most 10,000. [M1-A3]
- **REQ-SHR-037** Spaces and invisible characters at the start and end of a written story are removed when it is sent and never count towards its minimum; every character as typed, invisible ones included, counts towards its maximum. [ZW-1]
- **REQ-SHR-038** A story's title is at most 140 characters. [RQ-12]
- **REQ-SHR-141** The title field shows a character counter, the same as the story text. [RQ-12]
- **REQ-SHR-039** A story has 1 to 5 themes, counted when it is submitted. [J-2026-10-28-SHR]
- **REQ-SHR-040** A person has at most 3 open drafts; only never-sent stories count. [J-2026-10-25-SHR]
- **REQ-SHR-133** The open-drafts limit applies only to what the person does themselves. [D112]
- **REQ-SHR-041** A person sends at most 1 story for review in any 7 days. [D94]
- **REQ-SHR-134** Only a story's first send counts towards the weekly limit; sending it again after editing does not, and the limit applies only to what the person does themselves. [D113]
- **REQ-SHR-135** Each first send of a story counts towards the weekly limit for 7 days, even if the story is deleted meanwhile. [D113]
- **REQ-SHR-042** When a limit changes, it applies to everyone at once: every later action must meet the limits in force. [J-2026-10-30-SHRb]
- **REQ-SHR-043** An edit over a maximum is accepted only if it does not make it worse, so a long draft can still be trimmed; submitting needs every current minimum and maximum. [J-2026-10-30-SHRb]
- **REQ-SHR-044** Trusted submitters have no open-drafts or weekly limits; the hourly upload limit and the size limits still apply to them. [RQ-84]
- **REQ-SHR-140** Trusted submitters get the largest video and audio sizes and lengths an Admin could set. [BE-14]
- **REQ-SHR-046** Before a limit is reached, the share page shows what's left this week. [RQ-13]
- **REQ-SHR-047** At a limit, the share page explains kindly, says when the person can carry on, and holds that step back. [RQ-14]

## Uploading files

- **REQ-SHR-048** Files go straight from the person's browser to the outside services that store them; our servers never handle the files. [D80]
- **REQ-SHR-184** When a chosen video or audio file is surely incomplete (empty, unreadable, or an MP4, MOV or M4A that ends too soon), the page refuses it at once: "This file looks incomplete. If it's stored in the cloud, download it to your device first, or choose another file." [J-2026-12-29d]
- **REQ-SHR-186** When a chosen file can't be read within 10 seconds, the page goes on with what it knows of it. When its location data can't be taken off (REQ-SHR-117) within 30 seconds, the upload stops before anything is sent, with Try again. [J-2026-12-29d]
  Not: refusing on doubt, such as a slow read or a file type the check doesn't know.
- **REQ-SHR-180** When the browser can't tell a chosen file's length, the page takes it from an MP4, MOV or M4A file's header, and refuses a file longer than the limit before any upload. [TL1]
- **REQ-SHR-049** Video and audio uploads show progress, can pause and resume, and carry on after a reload. [RQ-85]
- **REQ-SHR-050** Our server, never the browser, decides which file belongs to a story, so nobody can point their story at someone else's media. [D80]
- **REQ-SHR-137** A file can be uploaded only to the person's own story, only while it is in editing and unchanged since the page loaded it, and only if it is the story's kind; a story keeps its kind, so to share the other kind the person starts a new story. [D80]
- **REQ-SHR-138** A picture's or video's width and height are above zero, and it is never taller than 1:3 or wider than 3:1. [D53]
- **REQ-SHR-051** A story has one video or audio file; replacing it deletes the old one at the video host at once. [J-2026-10-25-SHR]
- **REQ-SHR-053** When the person leaves the upload step while a video, audio file or picture is still uploading, by Back or the steps at the top, the step changes and the upload stops, with no question and no message; a recording made in the page is the exception (REQ-SHR-152). [BR6]
- **REQ-SHR-054** A stopped video or audio upload carries on from where it stopped when the person chooses the same file again; a stopped picture is chosen again. [J-2026-11-11-SHR]
- **REQ-SHR-175** When the upload link a stopped video or audio upload began with has ended, choosing the same file again sends it from the beginning, and the page says so. [MA4]
- **REQ-SHR-055** Going forward past the upload step, and sending, wait until its file and picture are complete. [J-2026-11-11-SHR]

## Recording in the browser

- **REQ-SHR-144** On a video or audio story's upload step, on a phone or a computer, the person can record in the page with "Record now" as well as choose a file. [BR1]
- **REQ-SHR-145** A recording stays on the device until the person chooses "Use and upload this file"; it then uploads as a chosen file does, with the same checks, limits and review, so a retake counts towards no limit. [BR1]
- **REQ-SHR-146** The recorder measures the recording's length itself and sends it with the upload, as a chosen file's length is sent. [BR1]
- **REQ-SHR-147** A video recording is an MP4 file, or WebM where the browser records no MP4; an audio recording is an M4A file, or Ogg where the browser records no M4A, and never WebM. The server takes Ogg audio. [BR2]
- **REQ-SHR-148** While recording, the screen shows only the camera's picture (a microphone for sound alone), the timer, the time left and the buttons. [BR3]
- **REQ-SHR-149** The person can pause and resume a recording; it stays one file, and the timer does not count the pauses. [BR4]
- **REQ-SHR-150** One minute before the person's longest recording, a note says "1 minute left"; at the limit the recording stops by itself and goes to the review. [BR5]
- **REQ-SHR-151** A video recording asks for 1080p, or the camera's best below it, at 8 Mbps. [BR7]
- **REQ-SHR-152** While a recording is only on the device (recording, at its review, or uploading after "Use and upload this file"), Back, the steps at the top, "Save Draft and Exit" and the site's links ask "Leave without your recording?", and closing or reloading the page brings the browser's own question. [BR6]

- **REQ-SHR-153** The front camera opens first; its preview is mirrored and the recording is not; Flip changes camera only before recording starts. [BR10]
- **REQ-SHR-154** In the Instagram, Facebook or WhatsApp browser, "Record now" shows how to open the page in Safari or Chrome, with "Copy the link"; choosing a file there works with no message. [BR9]
- **REQ-SHR-155** When the recorder can't start, or stops with nothing kept, the page says why and offers "Choose a file", "Use your camera app instead" on a phone or tablet only, and "Try again" where allowing the camera could help. [J-2026-12-12]
- **REQ-SHR-165** When the person presses "Turn on camera", the browser is asked for the camera at once, so it shows its own question when never answered; when the site or device blocks it, the page says how to allow it again. [J-2026-12-12b]
- **REQ-SHR-166** When the recorder can't find a device it needs, the page names the one missing (the camera, the microphone, or both), or names neither when the browser can't say which, and says the browser didn't ask because of it; it never blames a device that is there. [J-2026-12-13]
- **REQ-SHR-156** When the page is hidden while recording (switching app, locking the screen), the recording pauses and "Resume" carries on the same file. [BR15]
- **REQ-SHR-157** When the camera or microphone stops for good while recording, or the browser's recorder fails, the recording ends and what was recorded so far goes to the review. [BR15]
- **REQ-SHR-158** On a computer, once the camera or microphone is allowed and before recording, the recorder shows a "Camera" list and a "Microphone" list of the computer's devices ("Microphone" alone for an audio story); a phone or tablet has Flip instead. [BR18]
- **REQ-SHR-159** When the person picks a camera or microphone from a list, the preview switches to it; the lists are hidden while recording and at the review. [BR18]
- **REQ-SHR-160** The picked camera and microphone stay picked for the visit, through "Record again" and reopening the recorder; nothing is stored, so loading the page again starts with the browser's own. [BR18]
- **REQ-SHR-161** From "Record now" until "Use and upload this file" is pressed and that upload has finished, the upload step's Continue is greyed out; closing the recorder with nothing recorded gives it back. [BR19]
- **REQ-SHR-163** From "Record now" until "Use and upload this file" is pressed, the story keeps its earlier uploaded video or audio file, also after the page reloads or closes; pressing it replaces that file (REQ-SHR-051). [BR21]

## Upload limits

- **REQ-SHR-057** A person makes at most 5 video and audio uploads in any 7 days; pictures never count towards it. [PR-140]
- **REQ-SHR-058** A person makes at most 10 upload requests, for any file, an hour. [J-2026-10-25-SHR]
- **REQ-SHR-139** Replacing a file or deleting a story frees no upload limit: the limits count every upload made. [D113]
- **REQ-SHR-190** While a person's role is Admin (REQ-ACC-015), neither REQ-SHR-057 nor REQ-SHR-058 applies to them, whatever limits an Admin set for them; nothing else changes. Their uploads are still counted, so whichever of the two would otherwise apply to them applies again as soon as a role change takes effect (REQ-ACC-024). [J-2026-12-29j]
- **REQ-SHR-059** A video file is at most 4 GB. [M2-A4]
- **REQ-SHR-122** An audio file is at most 500 MB. [M2-A4]
- **REQ-SHR-123** A video file is at most 15 minutes long. [M2-A4]
- **REQ-SHR-124** An audio file is at most 15 minutes long. [PR-133]
- **REQ-SHR-060** The largest picture file is 3 MB; an Admin sets it between 200 KB and 6,914 KB, and never above what the longest picture upload time sends at 200 bytes a second. [MA4]
- **REQ-SHR-176** An Admin sets the longest upload time of a picture (4 h 30 min to start), an audio file (2 hours) and a video (9 h 50 min), each between 10 minutes and 9 h 50 min. [MA4]
- **REQ-SHR-061** The largest picture file is the same for everyone, trusted submitters too, and covers every picture: a written story's, an audio story's and a video's thumbnail. [J-2026-11-20-SHR]
- **REQ-SHR-062** The largest picture file is measured after the browser has made the picture smaller. [J-2026-11-20-SHR]
  Example: most photos come to 200 KB to 1 MB; a 2048-pixel picture of pure noise, the worst case, is just under 3 MB.
- **REQ-SHR-063** The browser checks the largest picture file before uploading ("This picture is too large: … Please choose a smaller one."); the server checks it again when the upload is asked for, and once more when the story is sent. [J-2026-11-20-SHR]

## Pictures

- **REQ-SHR-065** An audio story's picture and a video's own thumbnail can be uploaded, as a written story's picture can. [J-2026-10-30-SHR]
- **REQ-SHR-066** Before upload, the browser converts every picture to WebP, at most 2048 pixels on the long side, so no location or camera data leaves the device. [RQ-89]
- **REQ-SHR-067** A picture has no smallest size: the browser and the server take anything from 1 pixel up. [TC-7]
  Why: someone may want to share pixel art.
- **REQ-SHR-068** Before upload, the browser enlarges every picture under about 1,000 pixels on its longer side by a whole number, with hard pixel edges, until its longer side is at least about 1,000 pixels. [TC-7]
  Why: so it stays crisp on cards and in the video player rather than smeared.
- **REQ-SHR-069** Only the browser handles a picture's pixels; our servers see only its size in bytes, width and height. [TC-1]
- **REQ-SHR-070** When the person chooses a picture, it is added straight away, as a video or audio file uploads once chosen, with no "Add" button; a video's thumbnail is the exception (REQ-SHR-083). [J-2026-11-09-SHR]
- **REQ-SHR-071** While a picture is added, a line says whether it is being prepared, uploading or added; Continue waits while it uploads, and a failed upload keeps one "Try again" button. [J-2026-11-09-SHR]
- **REQ-SHR-072** A picture has no description: there is no "describe the picture" box, and none is stored or sent anywhere. [J-2026-11-14-SHRc]
- **REQ-SHR-073** Readers' pages give every story picture the same neutral alternative text, "A photo shared with this story". [J-2026-11-14-SHRc]
- **REQ-SHR-074** Audio and written stories' pictures are not cropped; they keep their own shape. [TC-5]

## Checking a picture on send

- **REQ-SHR-075** When a story with a picture is sent for review, the server reads only the stored picture file's own statement of its size, width and height, never the picture. [R3]
- **REQ-SHR-076** The picture passes only if it is all there (its exact size as recorded at upload), a WebP of the width and height recorded, and has no EXIF or XMP metadata and no animation; a colour profile and transparency are allowed. [R3]
  Why: a picture our page made never has metadata or animation; Chrome adds a standard colour profile to every picture.
- **REQ-SHR-077** When the picture fails that check, the story stays a draft and the person is told "Your picture hasn't finished uploading. Add it again, or remove it, then submit your story." [R3]
- **REQ-SHR-078** When the picture is bigger than the largest picture file now in force, the story stays a draft and the person is told "Your picture is larger than we can take now. Add a smaller one, or remove it, then submit your story." [J-2026-11-20-SHR]
- **REQ-SHR-079** When the picture storage cannot be reached, the story stays a draft and the person tries again later. [R3]
- **REQ-SHR-080** A picture that passes counts as processed, so a Moderator can approve the story. [R3]
  Why: until scanning is built, this check and the Moderator seeing every picture are what stand between an upload and the public.

## A video's thumbnail

- **REQ-SHR-081** On a video story's upload step, once the video is chosen, "Add a thumbnail (optional)" offers two tabs: "A picture" and "A moment from your video". [TC-1]
- **REQ-SHR-082** In "A picture", the chosen photo opens in a crop box with the video's own shape (kept within 1:3 to 3:1) that cannot be resized; the person moves and zooms the photo under it, which starts centred and as large as it can be. [TC-2]
- **REQ-SHR-083** Nothing is uploaded or saved to the draft until "Use this thumbnail"; Cancel goes back. The crop box is the only picture shown; there are no small previews. [J-2026-12-29]
- **REQ-SHR-084** When the person presses Continue while a crop is open, the page says "Use this thumbnail, or cancel it, before you go on." [TC-6]
- **REQ-SHR-085** Only the cropped picture leaves the device, never the original photo; once added, "Change how it's cropped" reopens the cropper on the same photo while this tab still has it. [TC-1]
- **REQ-SHR-086** In "A moment from your video", a slider moves through the video and "Use this moment" grabs that frame in the browser, adds it like any picture and goes back to "A picture", so the thumbnail shows once; the tab appears only when this browser can play the chosen video. [J-2026-12-13b]
- **REQ-SHR-087** The crop picture is one stop in the Tab order ("Thumbnail crop: arrow keys move the picture, plus and minus zoom"): arrow keys move it (with Shift, further), + and − zoom, and 0 centres it. [TC-8]
- **REQ-SHR-088** A labelled zoom slider with − and + buttons and "Centre" sit beside the crop, and after a move a polite spoken line says where the crop is ("Zoom 1.5 times. Showing the top left of your picture."). [TC-8]
- **REQ-SHR-089** The browser reads the video's shape from the chosen file, as it reads its length, with a phone's "turn this" note applied; if the browser cannot play the file, it reads an MP4 or MOV file's header. [TC-4]
- **REQ-SHR-090** When the shape is still unknown (another format, or a draft carried on in another tab or on another device), the thumbnail chooser waits with a plain line and appears, with no reload, once the video host reports the shape; the person can carry on and come back. [J-2026-12-13b]
- **REQ-SHR-167** When the person leaves the upload step and comes back, the thumbnail is still cut to the video chosen or recorded in this tab, so after removing the thumbnail the chooser shows at once. [J-2026-12-13b]
- **REQ-SHR-091** When the person chooses a new video, whatever its shape, the thumbnail is taken off and the page says "We've taken your thumbnail off because you changed your video. Choose one again if you still want it." [TC-3]
- **REQ-SHR-092** Accepting a new video takes the thumbnail off at the same moment, with nothing more asked of the browser; the nightly clean-up deletes the old picture file, as it does a removed picture's. [TC-9]
- **REQ-SHR-093** Carrying on with the same video's upload keeps the thumbnail. [TC-3]

## A video's picture at the video host

- **REQ-SHR-094** Once the video host has processed a sent story's video, the system makes it show the story's picture, or the host's own frame if there is none, and checks that it did. Sending again after Edit does the same. [TL2]
- **REQ-SHR-182** A video's thumbnail gets its full check when the story is sent, and a bad one stops the sending there (REQ-SHR-075 to REQ-SHR-079). It never sends a story back later. [TL2]
- **REQ-SHR-183** When the video host doesn't show the picture, the system tries again like any other work on the story's files. Until it does, the story stays waiting for review and can't be approved. [TL2]
- **REQ-SHR-185** When the video host fails over a picture that isn't the story's picture any more, that failure doesn't count as one of the tries. [TL2]
- **REQ-SHR-096** When the video host fetches the picture in time but takes over 20 seconds to save it, and meanwhile the person removes or changes the picture and sends again, the old picture can land; a Moderator or Admin then takes the story down and the person sends it again. [RE-5]
- **REQ-SHR-104** The story page shows the video host's player with no picture of our own over it. [J-2026-11-08-SHR]

## An audio story's picture video

- **REQ-SHR-105** Once an audio story's file is ready, the system makes a video of the story's picture (or the site's default waveform picture) in the picture's own shape, at most 1280 px on its longer side, with the sound unchanged, and uploads it as a new video at the video host. [DEC-4]
- **REQ-SHR-106** The audio story then shows that picture video instead of the audio file, keeping its edit number; the nightly clean-up deletes the audio file. [DEC-1B]
- **REQ-SHR-107** A new picture, or the picture taken off, makes a new picture video. [DEC-1B]

## Attached files on the page

- **REQ-SHR-109** The attached file's name is shown for a video, audio file or picture, on the upload step and on "Review and submit". [J-2026-11-14-SHRd]
- **REQ-SHR-110** On "Review and submit", each attached file has a tick and "Video attached", "Audio file attached", "Thumbnail attached" (a video's picture) or "Picture attached", with the file's name under it; a file still being processed shows its status line (REQ-SHR-013). [J-2026-11-14-SHRd]
- **REQ-SHR-111** The file's name is kept only in that browser tab, never on our servers; after a reload in another tab or on another device, the confirmation shows without the name. [J-2026-11-14-SHRd]
- **REQ-SHR-112** The tick shows only when the file is known to have arrived: a picture our server found in storage, or a video or audio file this tab finished uploading (and has not since asked to replace) or that the video host has started processing. [J-2026-11-14-SHRd]
- **REQ-SHR-113** Without the tick, a highlighted line with a button back to the upload step says what is wrong instead (REQ-SHR-114). [J-2026-11-14-SHRd]
- **REQ-SHR-114** The line says "Your video may not have finished uploading. We'll check when you submit." when another tab or device started it, "We couldn't read that video file…" when the video host could not process it, or "Your picture hasn't finished uploading." [J-2026-11-14-SHRd]
- **REQ-SHR-115** The page does not ask the video host whether a video or audio file arrived; only submitting does. So in a new tab or on another device, before the video host starts on the file, the "may not have finished uploading" line shows even for a file that did arrive. [SF-2]
- **REQ-SHR-116** After a replacement started and stopped in another tab or on another device, this tab may briefly show the old file as attached; submit always asks the video host, so nothing wrong is sent. [SF-2]

## Media storage

- **REQ-SHR-117** Before upload, the browser blanks an MP4, MOV or M4A file's location and device metadata in place, without re-encoding, so the file is the same size and plays the same; other files (MP3, WAV, WebM) and files it cannot read upload as they are. [J-2026-11-06-SHRb]
  Why: the video host's MP4 copies, used for "Download my data", would otherwise keep the location.
- **REQ-SHR-119** Nothing personal is stored at the video host: a video's title there is the story's id. [D69]
- **REQ-SHR-120** The video host keeps each video's original upload, as the browser sent it, beside the encoded copies in Frankfurt, for later social media processing; nothing uses it yet. [RE-1]
- **REQ-SHR-121** Every deletion of a video (erasure, a replaced or removed upload, a deleted story, the nightly clean-up of leftover videos) removes the whole video at the video host, original included. [RE-1]
