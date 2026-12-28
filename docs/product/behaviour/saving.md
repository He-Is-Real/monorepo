# Saving and sending

Who: Signed-in person, Moderator, Admin.
Data: none.
Next id: REQ-SAV-011

- **REQ-SAV-001** When something changed since the page opened it, the save is refused and the page asks to reload, dropping unsaved changes except where REQ-SAV-006 keeps them; nothing is merged or overwritten. If only a person's own story's processing moved on, its words, themes and picture unchanged, the save goes through. [KC-24]
- **REQ-SAV-002** A person sees their own change as soon as it is saved. [D25]
- **REQ-SAV-003** When the same save is sent twice, by a double tap or a retry, it is applied once. [D29]
- **REQ-SAV-004** When an Admin changes a limit, a theme or a legal text, a story already sent or published is never checked again; only its next send is. The exception: changing the rejected time or the editing time moves every story's deletion date at once (REQ-DAT-007). [KC-5]
- **REQ-SAV-005** When a check on a story cannot be made, the story is not sent, approved or shown: nothing unchecked reaches the public. The exception: an Admin's Approve anyway skips the waits for processing and the transcript, never the upload link's time (REQ-MOD-091). [KC-6]
- **REQ-SAV-006** When a Signed-in person presses Reload on their own story after its save was refused, the latest version shows; this tab's unsaved title and text stay in that tab under "Your unsaved changes", each with Copy, until they press Discard or send the story, and are never saved by themselves. [DH8]
- **REQ-SAV-007** When the browser comes back online on any page, each of a Signed-in person's drafts in that tab with changes not yet saved, a story not created yet included, is saved by itself as any other save, one save per draft at a time (REQ-ERR-034, REQ-SAV-001). [DH13]
- **REQ-SAV-009** When a draft's save fails in a way that may pass (no answer, a server error, the database restarting) while the browser is online, it is sent again by itself after 30 seconds, then about 2 minutes later, on any page: three tries in all (REQ-ERR-033, REQ-ERR-038). [BFX1]
  Not: a refusal, such as the story changed elsewhere or new terms to agree to.
- **REQ-SAV-010** New typing, "Try again", a page load and the browser coming back online each start a new set of three tries (REQ-SAV-009). A page that loads with words not yet saved sends them at once, as in REQ-SAV-007. [BFX7]
- **REQ-SAV-008** While a Signed-in person has words our server doesn't have, "Your unsaved changes" included, closing the tab, reloading or typing an address on any page shows the browser's leave question. Moving between pages and Back ask nothing, except Back to a page the browser loads anew, which asks like closing. [DH13]
