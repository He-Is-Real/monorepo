# Who can see or change what

Who: Visitor, Signed-in person, Moderator, Admin, the system.
Data: `docs/db-permissions.md`.
Next id: REQ-ACS-021

- **REQ-ACS-001** Each person's access rules are enforced by the database itself, not only by the app's code. [BE-5]
- **REQ-ACS-002** No part of the system can read more personal data than its job needs. For example, the nightly clean-up never reads a story's words. [BE-6]

## Stories

- **REQ-ACS-003** Everyone else, the public and other signed-in people, can read a story only while it is approved, and then only its published parts. [R11]
- **REQ-ACS-004** Someone who is not signed in can read only published stories, the themes, the legal texts, the sharing principles, the preparation guidelines and the questions to guide you, besides the site's own pages and their videos (REQ-BRW-046). [J-2026-12-31-SP]
- **REQ-ACS-005** A person can always read their own stories, in every state. [R11]
- **REQ-ACS-006** Who sent a story, its sharing consent and when it was given, and when the story was started are private: only the owner and the parts of the system that need them can read them, apart from what REQ-ACC-046, REQ-ACC-050 and REQ-MOD-191 let Admins see. [R11]
- **REQ-ACS-020** The public never sees what an Admin chose for the AI check: its system prompt, its areas' names and their guidance. The public repository never holds them. (planned) [AIM-8]

## A story's history

- **REQ-ACS-007** Which staff member took a step on a story is visible to staff only; the story's owner never sees it. [R6]
- **REQ-ACS-008** The staff member's email on a step is visible to staff only; the story's owner never sees it. [EM-1]
- **REQ-ACS-009** A person can read the history of their own stories, including the Moderators' decisions and notes. [R6]
- **REQ-ACS-010** Everyone else can read, of a story's history, only that it is approved and when it was first published, and only from the entry that makes it public now. [R11]

## Files

- **REQ-ACS-011** A person can read the records of their own uploaded files. [R12]
- **REQ-ACS-012** Everyone else can see a file only while a published story uses it, and then only what is needed to show it: its kind, size, length, thumbnail and transcript. [TC3]
- **REQ-ACS-018** A link to read a file that is not public is signed when its page is read and lasts one hour; reloading the page gets a fresh one. Download my data is the exception (REQ-PRO-032). [KC-3]

## A person's own records

- **REQ-ACS-013** A person can read their own account record and nobody else's. [D13]
- **REQ-ACS-014** A person can see their own record of recent sends. [D113]
- **REQ-ACS-019** A Signed-in person never needs an agreement to read, take down, delete or download their own things: a story (pressing Edit takes it down), their hearts or the whole account. [KC-4]
