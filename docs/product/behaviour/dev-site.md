# The dev site

Who: the system, Moderator, Admin (anyone building or testing the site), on the dev site only.
Data: `docs/db-permissions.md#who-connects` (the dev-seed login).
Next id: REQ-DEVS-008

- **REQ-DEVS-001** The dev site lives at the hosting provider's generated web addresses; heisreal.today stays with the prototype until Go live. [D7]
- **REQ-DEVS-002** Search engines do not list the dev site. [DEC-21]
- **REQ-DEVS-003** Dev has about 25 obviously fake stories covering every type and status, with fake people and short test videos. [D47]
- **REQ-DEVS-004** "Reset dev data" puts the dev data back in about a minute. It runs after every deploy to dev and deletes every story, hand-made ones included; their uploads still count towards the limits for 7 days. [DVR-1]
- **REQ-DEVS-005** Dev's test accounts are trusted submitters, on dev only. [D112]
- **REQ-DEVS-006** Dev has one Moderator and one Admin test account, on dev only, so automated tests act as staff with nobody clicking. Their addresses are secret, and every reset puts both accounts right. [DVT1]
- **REQ-DEVS-007** Every reset of dev also loads the same private AI check test stories and first configuration, and removes every other rating, configuration and test story. The public repository never holds them, and a missing or invalid file stops the reset before anything changes. [AITS-2]
