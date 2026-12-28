# Errors and database restarts

Who: Visitor, Signed-in person, Moderator, Admin, the system.
Data: none.
Next id: REQ-ERR-053

## When something goes wrong on our side

- **REQ-ERR-001** When something goes wrong on our side (a server error, a technical refusal, a rate limit, an answer that could not be read), every public page says only "Something went wrong. Please try again later.", even to staff. [MDF2]
  Not: the staff pages, `/moderation` and `/admin` and below (REQ-ERR-051).
- **REQ-ERR-002** No public page, and no answer to someone who is not signed-in staff, says why something failed on our side; a public page never shows an HTTP status or error code. The logs keep the full detail. [MDF2]
  Not: the database restart, which is named with its countdown (REQ-ERR-020).
- **REQ-ERR-051** When something fails on a staff page, Moderators and Admins alike read what failed, the cause in the log's words, the code and the HTTP status, with the reference. [MDF2]
  Example: "The picture couldn't be checked. Not a story's picture. bunny_unavailable (502)"
  Not: REQ-ERR-005, REQ-ERR-016 and REQ-ERR-018, whose plain words stay.
- **REQ-ERR-052** Before a staff page shows a cause, every password, key and sign-in token the system can recognise is taken out of it. [SED1]
- **REQ-ERR-032** An error message on a public page never repeats story text or other personal data. On a staff page, only the cause of an unforeseen error may, rarely, hold some. [MDF2]
- **REQ-ERR-003** Where it helps, the generic message adds what of the person's is safe, for example "Your story is saved.". [J-2026-11-09-ERR]
- **REQ-ERR-004** When the page's own JavaScript fails in the browser, it says "This page stopped working. Reloading it usually fixes this.", with "Reload page" and "Go to the home page". [LG-13c]
  Not: a page that fails while the server builds it, which shows the generic message.
- **REQ-ERR-005** When a call from the browser to our APIs gets no answer (offline, or none within the time allowed), it says "We couldn't reach He Is Real. Check your internet connection and try again." [LG-13c]
- **REQ-ERR-006** For REQ-ERR-005, a screen that did not load has a "Try again" button; after a button press (Save, Send, Delete) that button is how the person tries again, followed by what happens to their work, never where it is kept ("Not saved yet."). [DH10]
- **REQ-ERR-043** When loading more stories on the Stories page gets no answer (offline, or none within the time allowed), the page keeps the stories shown and says the REQ-ERR-005 message with a "Try again" button that loads more again; any other failure there says the REQ-ERR-001 message. [LG-13d]
- **REQ-ERR-008** Every error message from REQ-ERR-001 to REQ-ERR-006, and the restart countdown, shows a reference under it: a small quiet line "Reference: 0193…" with a Copy button. [LG-1]
- **REQ-ERR-009** The message on a card's player has a reference but no Copy button, because it sits over the picture and takes no presses; the reference can still be selected. [LG-1]
- **REQ-ERR-010** The reference means nothing to the person; it is made before each call to our APIs and is also on our log line for that call. [LG-1b]
- **REQ-ERR-011** When there is nothing to link (a page that could not be made, a crash in the page), the error screen makes a fresh reference. [LG-1b]
- **REQ-ERR-012** Messages about the person's own input have no reference. [LG-1]
- **REQ-ERR-013** When the page's JavaScript crashes, or a call gets no answer, the browser sends us one small report: the reference, the page's path and which of the two it was. [LG-1c]
- **REQ-ERR-014** A "no answer" report is sent once the page can reach us again, and is tried three times at most, then dropped; reports are kept in the page's memory only, never the browser's storage, and are lost if the page closes first. [LG-9a]
- **REQ-ERR-015** The browser never reports server errors; the servers log them. [LG-1c]
- **REQ-ERR-048** When the share page's recorder can't start, the browser sends us one small report: the page's path, the browser's error name from a fixed list, and whether a camera and a microphone were listed; never a device's name. [BR26]
- **REQ-ERR-016** Mistakes people can fix stay visible: a field too long, a file too big, a limit reached, a story changed in another tab. [J-2026-11-09-ERR]
- **REQ-ERR-017** A public page shows an API's own message only for refusals on the website's list of input refusals; any other refusal gets the generic message. [MDF2]
- **REQ-ERR-018** Pages that expect "not found" or "not allowed" explain it themselves, for example "This draft no longer exists" or "This page is for admins". [J-2026-11-09-ERR]

## While the browser is offline

- **REQ-ERR-046** While the browser reports it is offline, every page shows "You're offline." in one quiet line at the bottom of the screen, with no reference, and it goes when the browser reports it is back online; nothing else on the page changes. [DH2]
  Not: greying out or disabling buttons; a call that gets no answer still says the REQ-ERR-005 message, whatever the browser reports.
- **REQ-ERR-047** While the browser reports it is offline, a share flow save with no answer is followed, after the REQ-ERR-005 message, by "Not saved yet. It will save when you're back online."; what the person writes is kept. [DH10]
- **REQ-ERR-049** After a failed save's last try (REQ-SAV-009), the story's own steps and Share's first step say "Not saved yet." with "Try again". Other pages show nothing. [BFX6]
  Not: a refusal (REQ-ERR-038), which keeps its own message.
- **REQ-ERR-050** While a failed save is to be tried again by itself (REQ-SAV-009), its message is followed by "Not saved yet. We'll try again shortly." [BFX1]

## Retries

- **REQ-ERR-033** Whatever the system tries again on its own stops at three tries in all, the first one included, unless REQ-ERR-036, REQ-ERR-037 or REQ-ERR-044 says otherwise. [RT-1]
- **REQ-ERR-034** When a person is waiting (two saves colliding, "Delete my account", autosave of a draft changed in another tab, a piece of an upload), the system makes three quick tries, then the person sees the message they would have seen anyway. [RT-16]
- **REQ-ERR-035** Background work (media jobs, the evening resend of media jobs, putting the baseline Admins in place when the admin API starts) gets three tries, then the nightly clean-up picks it up where there is one. [RT-16]
- **REQ-ERR-042** The nightly clean-up also stops after 3 nights; then one error line is logged; for a story, the moderators' list shows what REQ-MOD-108 and REQ-MOD-110 say. [RT-16]
- **REQ-ERR-044** When a developer or an agent starts the hand-run resend, every media job not yet finished is sent to the media worker once more, however old and however often sent; nothing else starts it. [CWA-7]
  Why: the queue keeps a sent job 31 days, so after a longer worker outage only this sends it again.
- **REQ-ERR-045** When the hand-run resend sends a media job, the job's last-sent time and send count stay unchanged, so the evening resend and the moderators' "a problem on our side" treat the job as if the run never happened; the run's log event lists every job sent. [CWA-40]
- **REQ-ERR-036** A duty that must finish (a deleted account's files and sign-in account, REQ-DAT-038; a deleted story's pictures) keeps trying for ever, slowly, and logs an error line at every failure from the third on. [RT-16]
- **REQ-ERR-037** Finding the way back (reconnecting to the database after a restart, the media worker renewing its certificate, re-reading a secret or the log token) is not capped, so the site comes back by itself after a database restart; the certificate renewal logs an error line from its third failure on. [RT-2]
- **REQ-ERR-038** Only what passes by itself is tried again (a collision, a timeout, "busy"), never a refusal, and each action is retried in one place only; waiting in line is not a failure. [RT-16]
- **REQ-ERR-039** When a save needs its third try, the log says which record was fought over. [RT-16]
- **REQ-ERR-040** For now a developer is told only by that one clearly named error line in the logs; an alert that emails comes later, with emails and alerts. [RT-3]
- **REQ-ERR-041** The numbers were not measured first: one is raised later only where errors show a real need. [RT-17]

## When the database restarts

The database runs on spare capacity that the hosting provider can take back at any time, in dev and production.

- **REQ-ERR-019** When the hosting provider takes the database's machine back, the database restarts elsewhere within a few minutes and no data is lost. [J-2026-11-07-ERR]
- **REQ-ERR-020** While the database restarts, everything except public browsing (signed-in pages, saving, sharing, uploads, admin pages) shows "Our compute is currently restarting. Please try again in about 2 minutes." [J-2026-11-09-ERR]
- **REQ-ERR-031** While the database cannot be reached, every request not answered from the kept public answers, the sign-in lookup included, is answered at once with the restarting message and when to try again; nothing hangs. [J-2026-11-07-ARC]
- **REQ-ERR-021** The minutes count down in the browser from the server's estimate, in whole minutes rounded up; when the countdown runs out it says "Please try again later." instead, never "about 1 minute" or 0. [J-2026-11-09-ERR]
- **REQ-ERR-022** Without JavaScript, the page shows the server's estimate as it was. [J-2026-11-09-ERR]
- **REQ-ERR-023** After a save, a submit or an upload, the restart message shows at the bottom of the screen and the page keeps what the person typed. [J-2026-11-09-ERR]
- **REQ-ERR-024** A submit or an upload in the share flow says the restart message where it was tried, adding "Your story is saved.". [J-2026-11-09-ERR]
- **REQ-ERR-025** Other places that show their own error after an action show it there, with the named countdown at the bottom: saving a draft says the REQ-ERR-001 message, a staff page what REQ-ERR-051 says. [MDF2]
- **REQ-ERR-026** The estimate is 2 minutes, counted from when our server first saw the database go, never less than 1 minute. [J-2026-11-07-ERR]
- **REQ-ERR-027** The message at the bottom of the screen goes as soon as the next request the browser sends to our server for signed-in people or for staff succeeds, on the same page or another one. [J-2026-11-07-ERR]
