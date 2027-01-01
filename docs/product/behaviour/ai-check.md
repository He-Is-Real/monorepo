# The AI check

Who: Moderator, Admin, the system.
Data: `docs/db-permissions.md#the-ai-check-schema-07-ai-checksurql`
Next id: REQ-AIC-020

The AI check rates a story before our team reviews it. Who never sees a rating or the configuration is in REQ-PRO-050 and REQ-ACS-020.

## How a rating is made

- **REQ-AIC-010** When a person sends a written story for review, the AI check rates it at once, each time it is sent. [AIM-6]
- **REQ-AIC-011** When a video or audio story waiting for review gets its transcript, the AI check rates it. A video or audio story without a transcript never reaches the AI. [AIM-16]
- **REQ-AIC-012** The AI gets a story's title, theme names and words (the written body or the transcript). It never gets the byline, anything that names the person's account, file ids or a Moderator's note. [AIM-15]
- **REQ-AIC-013** When the AI check rates a story, it asks one question for each area of the configuration, made from the area's title and guidance. [AIM-18]
- **REQ-AIC-014** Each area's rating is a whole number from 0 to 100: 0 clearly fails, about 25 mostly fails, about 50 is unclear or mixed, about 75 mostly passes and 100 clearly passes. [AIM-4]
- **REQ-AIC-015** A story's main rating is its lowest area's, worked out by our system. The AI is never asked for a main rating. [AIM-3]
- **REQ-AIC-016** When a story is rated again, the new rating is added and the earlier ones stay until the story is deleted. [AIM-9]
- **REQ-AIC-017** When the AI fails to answer, the AI check tries up to 3 times in all, a few seconds apart. Then it keeps a failed rating with the reason and no numbers, and does not try again on its own. [AIM-12]
- **REQ-AIC-018** When the month's spending limit for the AI is reached, the AI check stops asking and keeps a paused rating with no numbers. [AIM-12]
- **REQ-AIC-019** Sending a story and deciding on it never wait for a rating. [AIM-12]
