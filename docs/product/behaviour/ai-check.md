# The AI check

Who: Moderator, Admin, the system.
Data: `docs/db-permissions.md#the-ai-check-schema-07-ai-checksurql`
Next id: REQ-AIC-108

## Contents

- The configuration
- The test stories
- The AI Test Dataset
- Whether it is on
- How a rating is made
- What Moderators see
- The moderators' pages
- The AI check page
- The AI Test Dataset page

The AI check rates a story before it is reviewed. Who never sees a rating or the configuration is in REQ-PRO-050 and REQ-ACS-020.

## The configuration

- **REQ-AIC-001** When an Admin saves the AI check's prompt and areas, they become the next numbered version, in use at once. Earlier versions stay as they were, and Moderators and Admins can read every version. [AIM-10]
- **REQ-AIC-002** When two Admins save the same version number, the first save stands and the second is refused, with nothing written. [AICB-1]
- **REQ-AIC-003** While an area stays in the configuration, it is the same area in every version, whatever its title. A configuration names the Sharing Principles version it was written against. [AIM-10]
- **REQ-AIC-004** When an Admin tests a configuration without saving it, it is a draft: never in use, and only Admins see it and the ratings made with it. An Admin gets their own newest draft back until a version is saved after it. [AICB-20]

## The test stories

- **REQ-AIC-005** When a test story is rated, its result is as expected if the main rating is inside the story's range. Good stories marked down, bad stories passed and bad stories out of range are counted apart, and a miss by 5 points or less is also "close". [AITS-7]
- **REQ-AIC-006** When a test has run for 10 minutes, it is finished, and every story without a rating counts as "couldn't be made". The newest test is the one shown. [AICB-1]
- **REQ-AIC-007** When a draft is tested and then saved unchanged, the saved version shows the draft's test results. Moderators see the results of saved versions. [AICB-1]
- **REQ-AIC-008** While a test story is kept back for the final check, the AI check's ratings and test results show nothing about it except the final check's counts. Only the AI Test Dataset lists it (REQ-AIC-075). [AITD-5]
- **REQ-AIC-009** When a Moderator or Admin opens the AI check, it shows the story most recently rated with a saved version. [AIM-21]

## The AI Test Dataset

- **REQ-AIC-072** When a Moderator or Admin changes a test story's expected range or its note, nothing else about the story changes. The story then names who last saved it, and when. [AITD-3]
- **REQ-AIC-073** When two people save the same test story at once, the first save stands and the second is refused, with nothing written. [AITD-4]
- **REQ-AIC-074** When a test story's range changes, every test is judged by the new range, earlier ones too. A test's results say how many working test stories were saved since it ran. [AITD-6]
- **REQ-AIC-075** Moderators and Admins can read every test story with its words, range and note, and change any range or note. Each is labelled "Validation set", kept back for the final check, or "Training set". [AITD-8]
- **REQ-AIC-106** Moderators and Admins can read when each saved version rated a test story, and its main rating or why there is none, newest first. A draft's ratings count only once it is saved unchanged (REQ-AIC-007); a validation set story is refused. [AITD-7]

## Whether it is on

- **REQ-AIC-021** Whether the AI check is on or off, Moderators and Admins can see if submitted stories are sent to the AI now, and if test stories are. They see nothing else about how the check is set up. [AICB-1]

## How a rating is made

- **REQ-AIC-022** When a person sends a written story for review, the AI check rates it at once, each time it is sent. [AIM-6]
- **REQ-AIC-023** When a video or audio story waiting for review gets its transcript, the AI check rates it. A video or audio story without a transcript never reaches the AI. [AIM-16]
- **REQ-AIC-024** The AI gets a story's title, theme names and words (the written body or the transcript). It never gets the byline, anything that names the person's account, file ids or a Moderator's note. [AIM-15]
- **REQ-AIC-025** When the AI check rates a story, it asks one question for each area of the configuration, made from the area's title and guidance. [AIM-18]
- **REQ-AIC-026** Each area's rating is a whole number from 0 to 100: 0 clearly fails, about 25 mostly fails, about 50 is unclear or mixed, about 75 mostly passes and 100 clearly passes. [AIM-4]
- **REQ-AIC-027** A story's main rating is its lowest area's, worked out by our system. The AI is never asked for a main rating. [AIM-3]
- **REQ-AIC-028** When a story is rated again, the new rating is added and the earlier ones stay until the story is deleted. [AIM-9]
- **REQ-AIC-029** When the AI fails to answer, the AI check tries up to 3 times in all, a few seconds apart. Then it keeps a failed rating with the reason and no numbers, and does not try again on its own. [AIM-12]
- **REQ-AIC-030** When the month's spending limit for the AI is reached, the AI check stops asking and keeps a paused rating with no numbers. [AIM-12]
- **REQ-AIC-031** Sending a story and deciding on it never wait for a rating. [AIM-12]

## What Moderators see

- **REQ-AIC-032** While a story has a rating made with a saved version since it last entered "Waiting for review", Moderators and Admins see its main rating in the list and on its review page, never a draft's. [AIM-7]
- **REQ-AIC-033** While a waiting story has no rating, Moderators and Admins see why: queued, waiting for its transcript, missing its transcript, couldn't be made, paused this month, or off. When none has come 10 minutes after the words were ready, it couldn't be made. [AICB-1]
- **REQ-AIC-034** When a Moderator sorts the stories waiting for review by lowest rating, the lowest main rating comes first and unrated stories last. [AIM-7]
- **REQ-AIC-035** When a Moderator or Admin presses "Check again with AI" on a story, it is rated once more with the version in use, and its earlier ratings stay listed. [AIM-6]
- **REQ-AIC-036** A rating that arrives never refuses a Moderator's decision. [AIM-12]
- **REQ-AIC-037** When a Moderator puts a rejected story back in the queue, the AI check rates it again once its words are ready. Ratings from before then stay listed but are not its rating. [AIM-9]

## The moderators' pages

- **REQ-AIC-064** The moderators' list shows each story's AI check as a badge: its main rating, or why there is none. "Lowest rating first" is offered only on "Waiting for review". [AIM-7]
- **REQ-AIC-065** A story's review page shows its AI check between the story and the decision: the main rating and one bar with its number for each area. [AIM-7]
- **REQ-AIC-066** When a Moderator or Admin points at an area, moves to it with the keyboard or taps it, they see the guidance that run's configuration version gave the AI for it. [AIM-23]
- **REQ-AIC-067** When a story has more than one run, a Moderator or Admin can pick any of them, newest first, and the rating and areas shown become that run's. [AIM-23]
- **REQ-AIC-068** After "Check again with AI" is pressed, the button waits until that run arrives, 10 minutes pass or the request fails. What failed is said in the AI check, and the rest of the page is not affected. [AIM-6]
- **REQ-AIC-069** While a rating is on its way and the review page is in view, the page shows it once it is made, without a reload, for up to 10 minutes. [AIM-7]
- **REQ-AIC-070** "Check again with AI" is not offered while the story is queued, waits for or misses its transcript, the month is paused, or the AI check is off. [AICB-1]
- **REQ-AIC-071** While submitted stories are not sent to the AI, a story that has a rating still shows it. If the page can't learn whether they are sent, it offers "Check again with AI", and a press that is refused says why. [AICB-1]

## The AI check page

- **REQ-AIC-078** The AI check page (Moderators and Admins) draws the check as a tube map: what goes in, the configuration, and the shown story's rating in each area. Every station is a link to what it names. [AIM-21]
- **REQ-AIC-105** While the AI check page's map shows a story, that story's title is written in full above the drawing. [AICB-21]
- **REQ-AIC-079** When a Moderator or Admin pastes a story's link or id in the AI check page's search box, that story opens on the map. Part of a title lists the matching waiting stories and test stories, each under its own heading. [AIM-21]
- **REQ-AIC-080** While an Admin has unsaved changes on the AI check page, its title says "Draft" and "Check with the draft" rates the shown story with them. The story's review page does not change, and an earlier draft's scores are marked as such. [AIM-22]
- **REQ-AIC-081** On the AI check page an Admin adds, renames, removes and reorders areas, by dragging or with arrow buttons. A save bar lists every unsaved change, and Save asks to confirm. [AIM-10]
- **REQ-AIC-082** When another Admin saved a version meanwhile, the AI check page asks to reload and keeps what was typed, on top of the newer version. [AICB-1]
- **REQ-AIC-083** When a Moderator opens the AI check page, the version in use shows as text, with nothing to change and no mention of a draft. They can check a waiting story again, never a test story. [AIM-10]
- **REQ-AIC-084** Before the first version is saved, the AI check page tells a Moderator there is none yet, and an Admin writes version 1 there. [AIM-10]
- **REQ-AIC-077** While an Admin has unsaved changes to the version in use on the AI check page, the page stores them as a draft a few seconds after typing stops and when the Admin leaves, and shows them again when that Admin returns. [AICB-20]
- **REQ-AIC-091** When an Admin presses Undo on the AI check page, their stored draft is cleared and the page shows the version in use now. The next change starts from that version. [AICB-20]
- **REQ-AIC-076** While submitted stories are not sent to the AI, none can be checked on the AI check page, and it says the check is off. The same goes for test stories while those are not sent. [AICB-1]
- **REQ-AIC-092** On the AI check page an Admin tests the version in use, or the draft on the page, on the working test stories or as a final check. The page shows how many are checked and how many couldn't be made, and the test carries on if they leave. [AITS-13]
- **REQ-AIC-093** A finished test shows how many stories are as expected and how many are not, each kind of miss, and each working story's expected range, rating and areas, listed as not as expected, changed since a chosen earlier version, or all. [AITS-13]
- **REQ-AIC-094** The final check shows only counts on the AI check page, and says why. [AITS-8]
- **REQ-AIC-095** On the AI check page a Moderator sees the test results of the version in use, and no button to start a test. [AITS-13]
- **REQ-AIC-096** While test stories are not sent to the AI, an Admin cannot start a test or a final check, and the AI check page says the check is off. Earlier results still show. [AICB-1]
- **REQ-AIC-097** When an Admin changes the draft after its test or final check, the AI check page says beside those results that the draft has changed since. [AITS-13]

## The AI Test Dataset page

- **REQ-AIC-098** The AI Test Dataset page (Moderators and Admins) lists every test story with its title, whether it is written, video or audio, its expected range and its note. The first 20 show, and "Show 20 more" adds the next. [AITD-1]
- **REQ-AIC-099** On the AI Test Dataset page a search by title and one filter at a time narrow the list: "Should pass" (lowest 75 or more), "Clear fail" (highest 30 or less), "Marginal" (any other range) or "Validation set". Each filter shows how many stories it holds. [AITD-8]
- **REQ-AIC-100** When a Moderator or Admin opens a story on the AI Test Dataset page, it shows the story's words, who last changed it and when, or that nobody has. One story is open at a time. [AITD-1]
- **REQ-AIC-101** While a change on the AI Test Dataset page isn't saved, its story is marked "Not saved" and keeps what was typed, also while closed, until it is saved or cancelled. The browser warns before the page is closed or reloaded. [AITD-1]
- **REQ-AIC-102** On the AI Test Dataset page a range is set with a quick choice or as two whole numbers from 0 to 100, and the note has 1 to 500 characters. While either is wrong, the page says why and saves nothing. [AITD-1]
- **REQ-AIC-103** When a story is opened on the AI Test Dataset page, a cover hides what the AI gave it: "The AI ratings are hidden, apply your judgement first." On a validation set story, the cover says why and can't be taken off. [AITD-7]
- **REQ-AIC-107** When a Moderator or Admin takes the cover off a story on the AI Test Dataset page, each of its ratings (REQ-AIC-106) shows its date, version and main rating, and how it compares with today's range, in a test result's words. The cover is back whenever the story is opened. [AITD-7]
- **REQ-AIC-104** When someone else saved a test story meanwhile, the AI Test Dataset page asks to reload, then shows their change and keeps what was typed, not saved yet. [AITD-4]
