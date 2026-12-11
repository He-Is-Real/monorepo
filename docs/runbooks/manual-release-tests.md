# Manual tests before a release

The checks a person runs by hand before each release to production, for what the automated tests
cannot reach: real phones, their cameras, and the apps around the browser. Run every test marked
live; a test marked planned joins the run once its feature is built. [BR11]

## Contents

- How to run and add tests
- Browser recording
- Browser recording on iPhone
- Browser recording on a computer
- Frozen iPhone code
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

## Browser recording

Every test in this section:

- **Status:** live.
- **Devices:** a real Android phone in Chrome and one real iPhone in Safari, signed in on dev.
  Every iPhone browser uses Safari's engine, so Safari stands for them all.
- **Covers:** recording a video or audio story in the page with the upload step's "Record now":
  REQ-SHR-144 to REQ-SHR-157.
- **Time:** about 45 minutes, with both phones side by side; the 15-minute test runs on both at once.

The iPhone checks are done by the owner by hand [BR15]. PRIN-10 and REQ-DIR-024 are unchanged: no
Safari or WebKit testing is added anywhere.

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
6. **Use and upload this file.** At the review, choose Use and upload this file and submit the story. Pass: the upload shows
   its progress and finishes; on dev the story waits for review, and a Moderator can play it with
   sound, upright, with the length shown at the review.
7. **A full 15 minutes.** Record without stopping. Pass: a note shows at 1 minute left; recording
   stops by itself at 15:00 and goes to the review; Use and upload this file uploads it. Write down the file size,
   the upload time and the connection (Wi-Fi or mobile data).
8. **Front camera and mirroring.** Choose Record now. Pass: the front
   camera opens first; the preview is mirrored (raise your right hand and it rises on the right of
   the screen); the recording plays the right way round (writing held up to the camera reads
   normally). [BR10]
9. **Flip.** Before recording, press Flip, then Flip again. Pass: it switches to the back camera and
   back; Flip is hidden while recording. [BR10]
10. **Instagram, Facebook and WhatsApp browsers.** Send yourself the dev share link in each app and
    open it from there. Choose a video first. Pass: no message, and the file uploads as usual.
    Then choose Record now. Pass: the message to open the page in Safari or Chrome shows, Copy the
    link works, and the link opened in Safari or Chrome finds the saved draft.
11. **Camera app fallback.** Block the camera for the dev site in the browser's settings, then
    choose Record now. Pass: the camera-blocked screen offers Try again, "Use your camera app
    instead" and "Choose a file"; the camera app records a clip that uploads like a chosen file.
    Allow the camera again afterwards. [BR13]
12. **Audio.** Start an audio story and choose Record now, allow the microphone, talk for about 30
    seconds, Stop, then Use and upload this file. Pass: the review plays the sound back, and the upload
    finishes; on dev a Moderator hears it with the length shown at the review. [BR2]

## Browser recording on iPhone

Status and what it covers are as in the section above. Run tests 1 to 12 on the iPhone in Safari,
and check these places with extra care, where iPhones differ most from Android. A failure here
stops the release like any other.

- **Switch app and lock the screen (tests 3 and 4).** iPhones stop the camera when the page leaves
  the screen. Pass: the recording is paused and kept, the camera comes back on return, and Resume
  carries on the same recording, with nothing recorded so far lost.
- **A full 15 minutes (test 7).** At 1080p and 8 Mbps the recording is about 900 MB, held in the
  phone's memory. Pass: Safari does not reload the page or crash, the recording reaches 15:00, and
  it uploads. Write down the iPhone's model and memory with the result.
- **Cameras (tests 8 and 9).** Pass: the front camera opens first, mirrored in the preview only;
  Flip reaches the back camera and returns.
- **Permission after a reload.** Allow the camera, reload the page, then choose Record now. Pass:
  if Safari asks again, allowing it starts the camera; refusing it shows the camera-blocked screen
  of test 11.
- **When the recorder can't start.** Besides test 11, refuse the camera when first asked, and try
  on an iPhone whose system is too old for the recorder if one is to hand. Pass: each time the page
  offers "Use your camera app instead" and "Choose a file", and both lead to an upload. [BR13]

## Browser recording on a computer

- **Status:** live.
- **Devices:** a computer in Chrome with a second camera or microphone plugged in (a USB webcam or
  a headset), signed in on dev.
- **Covers:** the Camera and Microphone lists, REQ-SHR-158 to REQ-SHR-160. Chromium's fake devices
  prove the switching in the automated tests; real devices can be slow or busy when switched.
- **Time:** about 5 minutes.

13. **Camera and Microphone lists.** Choose Record now and turn on the camera. Pass: the Camera
    and Microphone lists name the real devices. Pick the other camera, then the other microphone.
    Pass: the preview changes to that camera within a few seconds, and the first camera's light
    goes off. Record about 10 seconds, Stop, and play it back. Pass: the picture and sound are from
    the picked camera and microphone. Unplug the picked camera, then choose Record again. Pass:
    the recorder turns on the computer's other camera, or offers the ways out if there is none.
    [BR18]

## Frozen iPhone code

Code in the recorder that handles iPhones is frozen once these tests pass. [BR15]

- It sits in files or blocks marked with an `IPHONE-FROZEN` comment, with this file's path beside it:
  the three files in `apps/web/src/components/share/recorder/iphone/` (what pauses or ends a
  recording when the camera goes, the muted inline preview, and the recording itself).
- Its Chromium imitations are `apps/web/e2e/share-recorder-apple.e2e.ts`; they run on every pull
  request but prove only our reaction, not the iPhone's behaviour.
- Change it only when no change elsewhere will do, and say why in the pull request.
- A pull request that changes it says so in its body, and the iPhone tests above run again before
  the next release.

## Not on this list

These checks are also done by hand or by a developer, but not before every release:

- The restore drill: every few months and after big schema changes (`docs/runbooks/restore.md`).
- The SurrealDB notes with no pinning test: re-checked when the engine or the SDK is upgraded
  (`libs/database/SURREALDB-NOTES.md`).
- The developer-run upload tests on dev, `*.developer.ts` (`apps/dev-seed/README.md`).
