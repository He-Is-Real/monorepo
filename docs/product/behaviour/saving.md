# Saving and sending

Who: Signed-in person, Moderator, Admin.
Data: none.
Next id: REQ-SAV-006

- **REQ-SAV-001** When a Signed-in person saves their own story and it changed since they opened it, the page reads it again, applies their change if nothing they touched has changed, and asks them only when the two changes really clash. Staff pages ask to reload instead (REQ-ADM-019, REQ-ADM-024, REQ-MOD-053). [D70]
- **REQ-SAV-002** A person sees their own change as soon as it is saved. [D25]
- **REQ-SAV-003** When the same save is sent twice, by a double tap or a retry, it is applied once. [D29]
- **REQ-SAV-004** When an Admin changes a limit, a theme or a legal text, a story already sent or published is never checked again; only its next send is. The exception: changing the rejected time or the editing time moves every story's deletion date at once (REQ-DAT-007). [KC-5]
- **REQ-SAV-005** When a check on a story cannot be made, the story is not sent, approved or shown: nothing unchecked reaches the public. The exception: an Admin's Approve anyway skips the wait for processing, never the upload link's time (REQ-MOD-091). [KC-6]
