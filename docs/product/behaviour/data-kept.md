# Data kept and deleted

Who: the system, Admin.
Data: `docs/db-permissions.md#person-linked-tables`, `docs/db-permissions.md#erasure`
Next id: REQ-DAT-053

## Stories

- **REQ-DAT-001** When a draft (a story never sent for review) has had no edit and no resumed upload for 186 days, the nightly clean-up deletes it with its files. [D71]
- **REQ-DAT-003** Before the nightly clean-up deletes a draft, the person gets an emailed warning. (planned) [J-2026-10-30-DAT]
- **REQ-DAT-004** When a story has been rejected for 90 days (the default; an Admin can change it, REQ-DAT-007), the nightly clean-up deletes it with its files. [G3]
- **REQ-DAT-029** When a rejection is overturned, the story's rejected-time clock stops: only a story that is still rejected is deleted for being rejected. [G3]
- **REQ-DAT-005** When a story sent at least once (sent back, or taken down with Edit) is left in editing untouched for 186 days (the default; an Admin can change it, REQ-DAT-007), the nightly clean-up deletes it with its files. [G3]
- **REQ-DAT-006** For REQ-DAT-005, the last edit, a resumed upload, being sent back and being taken down each count as a touch. [G3]
- **REQ-DAT-007** On the Limits page an Admin sets the rejected time and the editing time, each 7 to 3,650 days; a change moves every story's deletion date at once. [G3]
- **REQ-DAT-008** The nightly clean-up never deletes a story that is waiting for review, published or hidden. [G3]
- **REQ-DAT-030** The nightly clean-up deletes a story only once the deletion date its owner sees on My submissions has passed. [G3]
- **REQ-DAT-031** Deleting a story deletes its history, every heart on it, its place in search, its pictures, its AI ratings, and the records of its files with their transcripts and captions. [AIM-9]
- **REQ-DAT-033** Clearing the IP address a story was sent from (REQ-DAT-016) is the only change ever made to an entry in a story's history. [G21]
- **REQ-DAT-036** A Moderator's or Admin's work email on a story's history is kept with that story and deleted with it; it is not removed when the staff member's own account is deleted. [EM-1]

## Files, records and logs

- **REQ-DAT-010** The nightly clean-up runs at 03:30 London time. [PR-141]
- **REQ-DAT-011** When a video at the video host is older than 48 hours and no story uses it, the nightly clean-up deletes it. [J-2026-10-30-DAT]
- **REQ-DAT-025** The clean-up of leftover videos deletes at most 50 of each kind a night. [PR-141]
- **REQ-DAT-026** When deleting an account's sign-in account fails, the system retries it. [D39]
- **REQ-DAT-014** The record of what a person submitted, for the weekly limit, is kept 7 days and deleted with the account. [D113]
- **REQ-DAT-046** When an uploaded file is replaced or removed, the nightly clean-up deletes the file, then its record with its transcript and captions. REQ-DAT-031 says what happens when its story is deleted. [TC19]
- **REQ-DAT-051** For the upload limits we keep when a person started each upload and its kind, never which story or file it was. It is kept 7 days and deleted with the account. [TC19]
- **REQ-DAT-015** A request key (which stops a resent request being applied twice) keeps who sent the request, a fingerprint of it and the answer given, so a repeat gets the same one; it expires 24 hours after the request, and the nightly clean-up deletes expired ones. [R4]
- **REQ-DAT-016** The IP address a story was sent from is cleared by the nightly clean-up 30 days after it was sent, keeping the status entry, and goes with the story. [G21]
- **REQ-DAT-017** The email a story was sent with is kept as long as the story and goes with the story or with the account. [EM-1]
- **REQ-DAT-019** Backups age out; they are never edited after a deletion, and restoring one replays the erasures logged since it was taken (`docs/runbooks/restore.md`). [D40]
- **REQ-DAT-028** Backups are taken nightly and kept in the UK. [RQ-107]
- **REQ-DAT-052** When a backup is 23 days old, it is deleted, and it can be recovered for 7 more days. A deleted story is therefore gone from every backup about 30 days after its deletion. [SFD-1]
- **REQ-DAT-020** Our services' logs are kept 30 days in London, and a copy 30 days at our log service in Frankfurt. [LG-3]
- **REQ-DAT-048** There is no audit log. A setting that can be changed records only who changed it last, and a legal text version records who published it. [DB2-R3]

## Deleting an account

- **REQ-DAT-037** Deleting an account deletes the person's stories with their history, their hearts and others' hearts on their stories, their uploaded files, their limits, the records those limits count from and their saved requests. [D39]
- **REQ-DAT-035** A story and its history are special-category personal data; REQ-DAT-037 says when they are deleted. [D39]
- **REQ-DAT-038** After an account is deleted, the person's videos, audio and pictures are deleted at the outside services straight away; any that fail are tried again every night until done, as REQ-ERR-036 says. [D40]
- **REQ-DAT-050** After an account is deleted, its sign-in account is deleted last, which signs the person out everywhere. [RQ-134]
- **REQ-DAT-039** After an account is deleted, all that remains of the account itself is an empty record with its creation date and the word "deleted", and a one-way fingerprint of the old sign-in id that cannot be turned back into it. [D37]
- **REQ-DAT-040** The fingerprint of a deleted account's sign-in holds no date and no link to anything else, and nobody can change or remove it. [D82]
- **REQ-DAT-041** The fingerprint of a deleted account's sign-in still counts as personal data, and the privacy notice says so. [PR-145]
- **REQ-DAT-042** A staff member can delete their account like anyone else, and their account then becomes an empty record like anyone's. [D37]
- **REQ-DAT-043** Staff work emails on the staff list are not story data: they are not linked to a person's account and are not deleted when an account is deleted. [S-1]
- **REQ-DAT-044** Nothing new can be stored for a person whose account has been deleted, even from a page they still had open. [D39]
- **REQ-DAT-045** Each account deletion is logged with internal ids only, no personal data. [D40]

## Where data is held outside the UK

- **REQ-DAT-021** The video host stores uploaded videos and audio in Frankfurt, Germany, because it does not offer London; pictures are stored in London. [D89]
- **REQ-DAT-022** The sign-in service, which holds sign-in data, is hosted in the US. [D6]
- **REQ-DAT-023** The video host's delivery network serves files worldwide. [D103]

## Running costs

- **REQ-DAT-049** The monthly hosting budget is £15, with alert emails at £3, £7.50 and £15; nothing is stopped automatically. [DEC-10]
