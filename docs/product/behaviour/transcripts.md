# Transcripts and captions

Who: the system (the transcript step on the worker machine), Visitor, Signed-in person, Moderator.
Data: a story file's transcript (`storyFile.transcript`) and captions (`storyFile.captions`); the transcript step is `apps/media-worker/src/transcript-rules.ts`.
Next id: REQ-TRN-029

The transcript step turns the speech recognition's timed segments into the transcript. Its rules are the lines under "The transcript step", and `apps/media-worker/src/transcript-rules.spec.ts` fails when they and the code differ: each rule's exact words, the fillers, the languages, every number and the set of rule ids. Change both in one pull request.

## The transcript step

- **REQ-TRN-001** When the transcript step runs, it puts the segments in time order, trims each and turns each run of spaces into one space. It joins a paragraph's segments with one space. [TC6]
- **REQ-TRN-002** When the detected language is English (`en`, any region), the transcript step removes the whole words `uh`, `uhh`, `um`, `umm` and `erm` in any case, each with a comma directly after it, and a space left before `.`, `?` or `!`. [TC6]
  Why: "um" is a word in German and Portuguese, so other languages keep every word.
  Not: "oh", "oof", "yeah" and "like" stay.
- **REQ-TRN-003** When a segment has no letter or digit left after REQ-TRN-002, the transcript step drops it. [TC6]
  Example: a segment that was only "Uh.".
- **REQ-TRN-004** When the transcript step starts a paragraph, or a segment follows one ending in `.`, `?` or `!`, it capitalises that segment's first letter. [TC6]
- **REQ-TRN-005** When a segment ends in `.`, `?` or `!`, the transcript step ends the paragraph there if it has at least 40 words and the next segment starts at least 0.4 seconds later, or if it has at least 100 words. [TC6]
- **REQ-TRN-006** When the transcript step makes a paragraph, the paragraph's start is its first segment's start in whole milliseconds from the start of the file, rounded down. [TC1]
- **REQ-TRN-007** When the transcript step finishes, it gives a list of paragraphs, each with its start in milliseconds and its text on one line, starts strictly increasing. That list is a story file's transcript as stored. [TC1]
  Not: times written into the text, such as `[1:47] And so…`.
- **REQ-TRN-008** The transcript step changes no other word: it adds, reorders and corrects none, keeps repeated and misheard words, and uses no language model. [TC6]
  Example: "and and and" stays, and so does a misheard name.

These rules are revisited when more stories come through.

## Where the transcript and captions go

- **REQ-TRN-010** When a person sends a video or audio story for review, the system transcribes its file once the video host has processed it. [TC4]
- **REQ-TRN-027** When a new upload arrives for a story's video or audio file that has a transcript or is being transcribed, the system deletes its transcript and captions and transcribes the new upload, whatever the story's state. Words of the older upload that come later are not stored. [MA3]
- **REQ-TRN-028** When the video host processes the same upload again, or its notice of an upload comes late or more than once, the file keeps its transcript and captions. [MA3]
- **REQ-TRN-011** Nobody edits a transcript, neither the person nor a Moderator; only transcribing the file again changes it. [TC5]
- **REQ-TRN-012** While a published story uses a video or audio file, everyone can read that file's transcript on the story page, as one of the parts REQ-ACS-012 lets everyone see. [TC3]
- **REQ-TRN-013** When the system transcribes a file, it stores captions keeping every word, as WebVTT in the one language detected, with the file's transcript; the video host's own transcription stays off. [TC16]
- **REQ-TRN-021** Only the system reads a file's captions from our database; Visitors, signed-in people and the story's owner never get them from us. [TC16]
- **REQ-TRN-022** While a story is published, the video host has its file's captions in their one language and no other; when the story stops being published, the system deletes them at the video host. [TC13]
  Why: anyone with a video's id can fetch its caption file from the video host without a token.
- **REQ-TRN-023** When putting captions on or taking them off the video host fails, the moderation decision or edit still stands, the system logs an error, and the nightly run puts the video host right. [TC15]
- **REQ-TRN-014** A story page with a transcript shows a "Transcript" button beside Share, closed at first; on wide screens it opens beside the player and on phones under it. Each paragraph's time plays the story from there, and the paragraph playing now is shaded. [TC1]
- **REQ-TRN-020** A story page's transcript starts with the line "Made automatically from the video. It may contain mistakes.", saying "from the recording" instead of "from the video" for an audio story. [TC10]
- **REQ-TRN-024** When a story's video or audio file has a transcript and can be played, its review page shows the same "Transcript" button and panel as the story page (REQ-TRN-014, REQ-TRN-020). With no transcript there is no button. [MA3]
- **REQ-TRN-026** When a story's video or audio file has a transcript and can be played, its owner's preview page shows the same "Transcript" button and panel as the story page (REQ-TRN-014, REQ-TRN-020). With no transcript there is no button, and the person can still preview and send the story. [ASF1]
  Example: a preview opened before the transcript is ready shows the button after a reload.
- **REQ-TRN-015** While the video or audio file a story uses has no transcript, a Moderator can't approve the story and reads "The transcript is still being made. Try again in a few minutes."; an Admin may Approve anyway (REQ-MOD-091). [TC21]
  Not: a written story, which has no transcript to wait for, or a published one, which stays published.
- **REQ-TRN-025** When a file's transcript can't be made (for example it has no speech), a Moderator who tries to approve its story reads "The transcript couldn't be made, so only an Admin can approve it." [TC21]
- **REQ-TRN-016** When a transcript is stored on the file a published story uses, search finds the story by the transcript's words, without its times; only the transcript of the file the story uses now is searched. [TC8]
- **REQ-TRN-017** When the system sends a transcribe job, it puts it on a queue of its own that names no worker machine, so a long transcription never holds back a story's other media jobs. [TC9]
- **REQ-TRN-018** Only a worker with transcription turned on takes transcribe jobs, and the first such worker to ask takes each one; a worker that cannot recognise speech does not start with transcription on. [TC9]
- **REQ-TRN-019** In dev, the always-on Raspberry Pi worker has transcription on unless turned off, and a PC worker a developer starts has it off unless they turn it on by hand. [TC9]
  Why: the PC is a fallback, or for testing and reproducing a bug; the Pi runs all day. REQ-DIR-038 says when a PC worker runs.
