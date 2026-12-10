# Manual tests before a release

The checks a person runs by hand before each release to production, for what the automated tests
cannot reach: real phones, their cameras, and the apps around the browser. Run every test marked
live; a test marked planned joins the run once its feature is built. [BR11]

## Contents

- How to run and add tests
- Browser recording (planned)
- Not on this list

## How to run and add tests

- Run on dev after the release's last change has deployed there, unless a test names another site.
- Write down each result with the phone's model, its system version and the browser's version. A
  failed test stops the release until it is fixed or the owner accepts it.
- Each test gives: what to do, the devices, what passing looks like, what it covers, and its
  status: `live`, or `planned: <feature>` for a feature not yet built.
- Add a test only for what an automated test cannot see. When an automated test starts to cover
  one, remove it here and name the automated test in the pull request.
- When a planned feature is built, its pull request changes the status to `live` and puts the
  feature's REQ ids in "Covers".

## Browser recording (planned)

Every test in this section:

- **Status:** planned: browser recording.
- **Devices:** a real iPhone in Safari and a real Android phone in Chrome, signed in on dev.
- **Covers:** recording a video story in the page on the share step's "Record now". The REQ ids are
  added when it is built.
- **Time:** about 30 minutes, with both phones side by side.

The iPhone tests go against PRIN-10 and REQ-DIR-024 (no testing on iOS, by hand included); the
owner is asked to confirm them as the exception.

1. **Record.** Choose Record now, allow the camera and microphone, talk for about 30 seconds, then
   Stop. Pass: the review shows the recording with picture and sound, and its length matches the
   timer.
2. **Pause and resume.** Record, Pause for about 10 seconds, resume, then Stop. Pass: one recording,
   with no gap or frozen picture where it was paused; the timer did not count the pause.
3. **Switch app and come back.** While recording, open another app for about 10 seconds, then come
   back. Pass: the recording is paused, nothing recorded so far is lost, and resuming carries on
   the same recording.
4. **Lock the screen.** While recording, lock the phone for about 10 seconds, then unlock. Pass: as
   for switching app. If the phone asks for the camera again, allowing it carries on.
5. **Retake.** At the review, choose Record again and record a second take. Pass: the first take is
   gone, the second is shown, and nothing was uploaded or counted towards the weekly uploads.
6. **Use this.** At the review, choose Use this video and submit the story. Pass: the upload shows
   its progress and finishes; on dev the story waits for review, and a Moderator can play it with
   sound, upright, with the length shown at the review.
7. **A full 15 minutes.** Record without stopping. Pass: a note shows at 1 minute left; recording
   stops by itself at 15:00 and goes to the review; Use this uploads it. Write down the file size,
   the upload time and the connection (Wi-Fi or mobile data).
8. **Front camera and mirroring.** Pass criteria awaiting BR10 (the owner's answer on front camera
   and mirroring); the text that follows is the recommendation. Choose Record now. Pass: the front
   camera opens first; the preview is mirrored (raise your right hand and it rises on the right of
   the screen); the recording plays the right way round (writing held up to the camera reads
   normally).
9. **Flip.** Pass criteria awaiting BR10 (the owner's answer on front camera and mirroring); the
   text that follows is the recommendation. Before recording, press Flip, then Flip again. Pass: it
   switches to the back camera and back; Flip is hidden while recording.
10. **Instagram, Facebook and WhatsApp browsers.** Send yourself the dev share link in each app and
    open it from there. Choose a video first. Pass: no message, and the file uploads as usual.
    Then choose Record now. Pass: the message to open the page in Safari or Chrome shows, Copy the
    link works, and the link opened in Safari or Chrome finds the saved draft.
11. **Camera app fallback.** Block the camera for the dev site in the browser's settings, then
    choose Record now. Pass: the camera-blocked screen offers Try again, Record with your camera
    app instead, and choosing a file; the camera app records a clip that uploads like a chosen
    file. Allow the camera again afterwards.

## Not on this list

These checks are also done by hand or by a developer, but not before every release:

- The restore drill: every few months and after big schema changes (`docs/runbooks/restore.md`).
- The SurrealDB notes with no pinning test: re-checked when the engine or the SDK is upgraded
  (`libs/database/SURREALDB-NOTES.md`).
- The developer-run upload tests on dev, `*.developer.ts` (`apps/dev-seed/README.md`).
