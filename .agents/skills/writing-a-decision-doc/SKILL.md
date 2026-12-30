---
name: writing-a-decision-doc
description: >
  How to ask the owner to decide something, and how to answer the owner's questions in writing: one
  plain HTML decision doc in the project repository. Use whenever a decision at the database, API or
  behaviour level is needed, a product, service or system is being chosen, several questions are open
  at once, or the owner asked questions that need written answers. Also use when the owner answers on a decision doc and the page needs updating,
  and before ending a turn while a question in the thread still waits on the owner. Also use whenever the owner
  asks for a diagram of the database, on a page or on its own.
---

# Writing a decision doc

The wording follows the `writing-for-agents` skill (`.agents/skills/writing-for-agents/SKILL.md`). The rules below are about the page.

## Where and what

- A decision doc is one plain HTML page in the project repository's `context/research/` folder.
- It copies the CSS of an existing page there and loads no outside assets.
- Questions for the owner never go in a chat list and never in a hosted doc (a Claude Doc or a chat artifact).
- A question about one bug goes in the bug's ticket in the private project repository, not on a page:
  1. Give the ticket the label `needs human input`, the options as a table and a line `**Recommendation:** <letter>`. It needs no id prefix and no pills.
  2. In the project repository, run `node tools/needs-human-input.mjs`, then commit and push the page it writes, `context/needs-human-input.html`. Show that page as below, naming the ticket numbers in place of question ids. The owner reads it there and answers in chat, for example "188 A".
  3. After the answer, write the owner's exact words and the date on the ticket, take the label off, and do step 2's run, commit and push again.
- A bug question that needs a diagram, or that settles several tickets, goes on a decision page. Each ticket keeps the label and links to the page without repeating the options.
- Every other question waiting on the owner goes on a page with options and a recommendation, and so do the answers to the owner's questions and the choices that follow from them. Chat only points to the page. One quick yes/no may be asked in chat.
- A secret to hand over or a job for the owner to do is not a question: it goes in a card titled "not a decision, to do".
- After every change to the page: commit and push. An unpushed page can be lost with the machine.

## Before you ask

1. Search for an earlier answer by the thing's name (`tf-bunny`), not your question's words: the monorepo, the project repository's `context/`, and its tickets, closed ones included.
2. If an answer covers this case, follow and cite it instead of asking. Ask again only when a fact behind it has changed or it left this case open, and start the question with that answer and what changed.
3. Check in the code that the option you recommend closes every route to the problem, not only the reported one.

## Showing the page to the owner

The agent whose thread the owner reads does both steps. A sub-agent that writes a page sends back its absolute path instead.

1. Open the page in the owner's browser with `xdg-open <file>` when a question on it starts waiting on the owner in this thread, and after every later change to the page. Do it without asking.
2. While any question on the page is open, end every final message in the thread with a link to the page and the ids of the open questions. The owner may have closed the browser window, and an earlier link is hard to find in a long thread. Write the link as a Markdown link to the absolute path, then the `file://` address in backticks to paste into a browser. For example:

   Waiting on you: WOS3 and WOS4 in [Worker OS base](/home/me/project/context/research/worker-os-base.html), `file:///home/me/project/context/research/worker-os-base.html`

## Each question

- It has its own id with a prefix no other page uses. Its title is the question in plain words.
- It uses plain words and short sentences. Every id it mentions (a decision, a pull request, a concern) comes with one line saying what it is.
- It carries exactly one kind pill, saying where its rule would live (the `writing-the-reference` skill): "Behaviour" (a promise to people, in the behaviour files), "Direction" (a short high-level line on the direction page) or "Engineering" (how it is built: a code comment, not the docs).
- It adds a level pill only for a level the answer changes: "Database" only when the answer would change what the database stores or its permissions, "API" only when it would change the API. Never a "No database change" pill, or any "no X change" pill.
- The page's "How to read it" note says what each pill means.
- It says in plain words what happens today, what the problem is for a person or for the data, and what is being asked.
- It shows the current proposal only: options in a table (what it means, good, less good), or a comparison table when the options are products or systems. No history, no struck-out or withdrawn text.
- Each option gives its cost (rough size, extra rules and tests) next to its benefit.
- A question about a bug or a risk gives its score, `Severity: S × probability P = N/100, Band`, by the scales in `docs/risks/register.md`, the same as its ticket would. Never a word chosen by feel, such as "low to medium". Work it out again when the facts change.
- It ends with a recommendation that weighs cost against benefit: the cheaper option unless the benefit is concrete.
- A question that changes what is stored has a database diagram with the real table and field names, the new and changed parts marked, and a walk-through in plain words ("Database diagrams" below). A question about structure has an architecture diagram.

## Comparison tables

A question that chooses between products, services or systems shows them side by side in one comparison table, so the owner can see on one row how they differ. It replaces the options table.

- Each option is a column, headed with its letter, name and plan ("B. Linear, free"). The recommended option is column A, lightly tinted. Each thing compared is a row.
- Once the owner has seen the page, each option keeps its letter and column, so an answer like "TK1 A" always means the same product. If the recommendation changes, move only the tint.
- The first rows are what the owner asked for, in the owner's words. Then come the cost for our team size, the plan's limits, privacy and where data is stored, any new account or supplier, whether agents can use it, the set-up work, and how to leave later. Leave out a row that is the same for every option, unless the owner asked for it.
- The last two rows are "Best reason to pick it" and "Main drawback".
- A cell starts with the answer in a few words, then at most two short sentences on the catch. For example, in the row "Ticket limit": "250. Our open bugs alone are about 80."; in "Code links back to the ticket": "By hand. Someone must paste the full link."; in "Leaving later": "Not checked."
- The answer is a coloured pill where the row has a good and a bad end: green does what was asked, amber works with a catch, red does not. The words carry the meaning without the colour. A line under the table explains the colours and gives the date the facts were checked.
- Every fact about a product is for the exact plan in the column heading and comes from the product's own current pages, linked in the footer. A cell says "My view" for an opinion and "Not checked" for a gap.
- Compare at most five options. Name each ruled-out product below the questions with the one reason it fell.
- The recommendation names the rows that decide it, and what would have to matter more for another option to win.
- The table scrolls sideways inside its own box on a phone, with the row names fixed at the left.
- When the question is answered, the table moves to the findings below the questions, with a line saying which option was chosen.

## Mockups

A mockup on the page draws the site as it will look, so the owner judges the real design.

- Use the theme's colours, font (DM Sans) and corner radii from `libs/web-ui/src/styles/theme.css` in the monorepo, copied into the page's CSS.
- Draw every icon and control with the line icons in `libs/web-ui/src/icon.tsx`: copy the SVG paths into the `<svg>` its header shows.
- Never use an emoji or a text symbol (▶, ⏸, ★, ✓, ←) for an icon or a control: the owner finds it unprofessional (look rule REQ-LOOK-050). If no icon fits, add one to the icon set in the pull request that builds the screen.

## Database diagrams

Every diagram of our tables and fields uses one format, on a decision page and when the owner asks to see the database.

- To show the whole database, run `python3 context/research/tools/db-full-diagram.py` in the project repository. It draws `context/research/db-full-diagram.html` from the schema on the monorepo's `origin/main`. Commit, push and open that page.
- The tool stops when a new table has no place or a new link has no route. Add them in the tool, not in the page it writes.
- For part of the database, or for a change not built yet, copy the SVG and its CSS from that page and keep only the tables the question needs.
- Tables are plain boxes in columns: the name, then one row for each field, with the field on the left and its type on the right. `?` after a type means the field can be empty.
- Lines are square, run in the gaps between columns and never cross a table. Links to the same table share one line and one colour. Move a table when two lines would look joined.
- A table has no description, and nothing is marked as new or removed. On a decision page, only what the question would change is marked, in green.
- Look at the finished diagram once at 1600 px wide before showing it.

## Order and compactness

- Open questions come first, the most important first.
- A real choice at the behaviour, database or API level comes before a wording or filing question.
- A question that settles many others comes before the ones it settles.
- An answered question leaves the open list. So does a question settled without the owner, for example one an earlier answer already covers.
- Each of those becomes one short line (the question in a few words, the outcome, the date) in a section at the end: "Answered" or "Settled without you".
- A compacted line keeps no options table, no problem text and no recommendation. It keeps the question's id and anchor, so old links still land.
- The page's opening counts say how many questions are open and how many are answered.

## The decided box

- An open question has no decided box and no empty placeholder for one. An open table row's answer cell is empty.
- When the owner decides, the decision is recorded in green with that question: the label "Decided", the date, the owner's exact words in quotes, and one sentence on what that means in practice.
- A compacted answered line carries those four things itself. It replaces the expanded question and any separate box.
- The label never contains a person's name.
- An answer that asks something back, or corrects the question, is not a decision. The question stays open and is rewritten in place: its text answers what the owner asked, its options are the current ones only, and its recommendation is revised. The owner's words are not quoted, no box says what was asked, and no line names an option or letter that is no longer offered ("old B", "the earlier A").
  Why: the owner reads each question once, as it stands; a trail of earlier versions makes them re-read what they have already settled (owner, 30 December 2026).

## How to answer, and the footer

- The page ends with a short "How to answer" note: an id and a letter is enough, a range of rows may be confirmed at once, and rows not mentioned stay open.
- The footer names the tool, model and thinking mode "on behalf of" the owner, and the page's sources.

## Afterwards

- A decided answer is what the Behaviour decisions row and an agent's pull request cite (its rows: the `writing-the-reference` skill).
- The behaviour and direction lines that follow from a decision are written as the `writing-the-reference` skill says.
