# Consent, privacy and terms

Who: Visitor, Signed-in person, Admin, the system.
Data: `docs/db-permissions.md#legal-texts-and-agreements-schema-05-legal-textssurql-plan-4e`
Next id: REQ-CON-064

## The four texts

- **REQ-CON-001** There are four texts: the terms of use (which include being 18 or over), the testimony consent (keeping and publishing a person's stories, special-category data under GDPR Article 9), the social media sharing consent (per story, optional) and the privacy notice. [J-2026-11-01-CON]
- **REQ-CON-002** Each text has numbered versions from 0; a saved version can never be changed or deleted. [J-2026-11-01-CON]
- **REQ-CON-044** Each version of a text keeps its full text and when it was published. [J-2026-11-01-DB]
- **REQ-CON-047** Visitors and Signed-in people never see which Admin published a version of a text. [PR-182]
- **REQ-CON-045** Everyone, signed in or not, can read every version of each text; only an Admin publishes a new version, and it always takes the next number. [J-2026-11-01-DB]
- **REQ-CON-003** Version 0 of each text is a draft written from how the system works today, marked "Draft, to be reviewed before go-live". [J-2026-11-01-CON]
- **REQ-CON-004** The testimony consent and the privacy notice say who sees a story before it is public: while it is a draft, the person and a small number of admins (for support and safety); while it is waiting for review, the person and our moderators. [J-2026-11-05-CON]
- **REQ-CON-005** The terms of use (section 5) say we may permanently block the email and IP addresses of someone who breaks them. [LT-1]
- **REQ-CON-059** The terms of use end with "Questions:" and an email link to info@heisreal.today. [J-2026-12-28d]
- **REQ-CON-060** The privacy notice ends with "Questions" and an email link to info@heisreal.today. [ASF4]
- **REQ-CON-006** The testimony consent says we may use automated tools, including AI, for transcripts, captions and summaries, and to check a story against our sharing principles and submission criteria before our team reviews it, which gives numbers to the staff who review stories. The privacy notice says the same of the check, and neither text promises that a person decides. (planned) [AIM-2]
- **REQ-CON-007** The privacy notice lists the address a story was sent from (30 days) and the block list under what we collect, how long we keep them and our legitimate interest, and AI tools under where it's stored. [LT-1]
- **REQ-CON-008** The privacy notice lists the email each story is sent with under what we collect, our legitimate interest and how long we keep it (as long as the story). [EM-1]
- **REQ-CON-009** The privacy notice's block list line under what we collect includes "and a short note on why". [BN-6]
- **REQ-CON-010** The privacy notice is written to the people who use the site and doesn't cover staff, so staff members' emails on their actions aren't in it. [EM-1]
- **REQ-CON-057** The privacy notice says: "If you record in the browser, the recording stays on your device until you choose to use it, then it is uploaded like a file." [BR12]
- **REQ-CON-058** The privacy notice says we record when a person submitted stories and uploaded files, and each file's kind, for 7 days even if the story is deleted; and that an AI tool on a computer we look after in the UK makes transcripts and captions. [TC20]
- **REQ-CON-063** The privacy notice names TypeSafe AI in the United States as the company that gets a story's words for the AI check, and says the transfer is under standard contractual clauses and the UK Addendum. (planned) [AIM-1]

## The sharing principles

- **REQ-CON-061** The sharing principles are a fifth versioned text, not a legal text: the five principles a story is expected to honour, with their scripture. Before a story, a person agrees to the latest version beside the testimony consent, with a box of its own. [SP1]
- **REQ-CON-062** Admins publish the sharing principles as they do the four texts, and versions are kept the same way (REQ-CON-002, REQ-CON-029, REQ-CON-030, REQ-CON-044, REQ-CON-047). Everyone can read every version through the public API. [J-2026-12-31-SP]

## Agreeing

- **REQ-CON-011** When a Visitor signs up, they tick one box: "I am 18 or over and agree to the terms of use". [J-2026-11-01-CON]
- **REQ-CON-012** Before their first story, a Signed-in person agrees to the testimony consent and the sharing principles, once for their account; agreeing to a newer testimony consent covers their earlier stories too. [SP1]
- **REQ-CON-013** At the end of sharing a story, an optional, unticked box lets us share that story on social media, naming every platform; it is chosen per story. [J-2026-11-01-CON]
- **REQ-CON-052** When a person is asked to agree to the terms of use, the testimony consent or the sharing principles, each text starts folded under its own name, as "Read the testimony consent (version N)"; opened, it shows that version in full. [SP1]
- **REQ-CON-053** Whether a person opened a text or turned on its "Show what changed" switch is never kept: every visit starts folded with the switch off. [CL3]
- **REQ-CON-055** When a person opens a text to agree to it, the text, or what changed while the switch is on, sits in a box at most half the screen high that scrolls inside itself, by keyboard too; the switch stays above it. [CL7]
- **REQ-CON-015** The privacy notice is shown and linked next to every box. [J-2026-11-01-CON]
- **REQ-CON-038** Nobody ticks a box for the privacy notice. [J-2026-11-01-CON]
- **REQ-CON-039** Nobody is recorded as having read the privacy notice. [PCA-P1]
- **REQ-CON-040** The privacy notice is called "privacy notice" everywhere. [J-2026-11-01-CON]
- **REQ-CON-016** Boxes are never ticked in advance. [J-2026-11-01-CON]
- **REQ-CON-017** The system refuses to start, edit, upload or submit a story until the person has agreed to the latest terms of use, testimony consent and sharing principles, and refuses a heart until they have agreed to the latest terms of use. [SP1]
- **REQ-CON-018** A person can agree only to the latest version, and only to the version the page showed them; the time recorded is the server's, never the browser's. [J-2026-11-01-CON]
- **REQ-CON-041** When a person agrees again to a version they have already agreed to, nothing changes. [J-2026-11-01-DB]
- **REQ-CON-042** Nobody can agree or consent on another person's behalf. [J-2026-11-01-DB]
- **REQ-CON-020** Nothing is shared beyond heisreal.today until the story is public there, except the words sent for the AI check (REQ-CON-063). [J-2026-11-01-CON]
- **REQ-CON-021** Agreeing to the testimony consent doesn't waive the person's right to object to how their story is edited or presented. [J-2026-11-01-CON]
- **REQ-CON-022** Deleting the account withdraws everything; deleting a story withdraws consent for that story, and taking it down to edit stops its use until it is approved again. There is no other withdrawal. [J-2026-11-01-CON]
- **REQ-CON-051** When an account has not agreed to any version of the terms of use 30 days after it was made, the nightly clean-up deletes it as "Delete my account" does, without a warning. The person can sign up again with the same email (REQ-ACC-012). [RQ-58]
  Not: an account that agreed to an older version, but not the latest, is never deleted this way.

## When a text changes

- **REQ-CON-023** When a text changes, the person agrees again before carrying on; the opened text has a switch "Show what changed since version M", off at first, that shows what changed (the old words struck through, the new ones marked) in place of the full text. [J-2026-12-09-CON]
- **REQ-CON-054** When a newer version of the terms of use, the testimony consent or the sharing principles is saved while a person agreeing again reads, nothing is agreed for that text, it folds with the switch off, its box is unticked, and they are told to tick it again. [SP1]
- **REQ-CON-056** When a newer version of the terms of use, the testimony consent or the sharing principles is saved while a person reads it for the first time, it isn't agreed to: it starts again with the new version, folded, unticked and without a switch, and a pop-up says it changed. [SP1]
- **REQ-CON-024** When the testimony consent or the sharing principles change, one banner after sign-in asks the person to agree again; it never shows on the share page, which asks within the flow, and "Not now" hides it for that page only. [SP1]
- **REQ-CON-025** When an upload is refused because the person hasn't agreed to the latest text, the same agree-again screen opens, and the upload carries on once they agree. [J-2026-11-01-UPL]
- **REQ-CON-027** When the sharing text changes while someone is submitting, the submit is refused, the draft is kept, and they see the new text and decide again. [J-2026-11-01-CON]
- **REQ-CON-048** When the privacy notice has a newer version than the one this browser last showed, every Visitor and Signed-in person sees a banner "Our privacy notice has changed" with "Read what's changed" (the privacy notice) and "OK". [PB-1]
- **REQ-CON-049** "Read what's changed", "OK" or opening the privacy notice stops the banner in that browser; a browser that has shown no version yet shows no banner. [PB-1]
- **REQ-CON-050** Every new version of the privacy notice shows the banner. [PB-2]

## Consent texts page

- **REQ-CON-029** On the consent texts page an Admin publishes a new version of any of the four texts: a text box, the changes against the current version, a preview, then confirm. [J-2026-11-01-CON]
- **REQ-CON-030** A saved version is in force at once. [PCA-P6]
- **REQ-CON-031** From 1280 px wide, the editor below the page's header is twice the standard content width, so the text box and the preview side by side each get up to the standard width; narrower screens keep the standard column. [J-2026-11-14-CON]
- **REQ-CON-032** From 768 px wide the text box grows to its whole text, so it never scrolls inside and the page scrolls instead; on phones it is a 20-line box that scrolls inside. [J-2026-11-17-CON]
- **REQ-CON-033** The texts are picked with underlined tabs, each giving its current version and the date it came into force ("v0 · 14 Nov"): one row from 768 px, two to a row on phones. [J-2026-12-31-SP]

## Cookies and contact

- **REQ-CON-035** The site uses only essential cookies and storage (sign-in, the light or dark choice, the newest privacy-notice version shown, the video player's own settings), so there is no cookie banner, only a footer note linking to the privacy notice. [PB-1]
- **REQ-CON-036** Anything non-essential (for example analytics or error replay) needs the Visitor's opt-in first. [RQ-50]
- **REQ-CON-037** Contact is an email link (info@heisreal.today), not a form, until emails exist. [RQ-51]
