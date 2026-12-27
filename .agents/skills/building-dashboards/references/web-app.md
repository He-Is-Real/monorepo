# Stats and admin pages in the website

Tool notes for the `building-dashboards` skill. The rules are in `../SKILL.md`; every one applies to a
page of numbers in `apps/web` as it does to an Axiom dashboard. No such page exists yet, and no chart
library is chosen: this file holds what is already fixed, and the first pull request that builds a
stats page adds the rest here.

## What is already fixed

- The numbers a page shows, the route that serves them and who may open the page are behaviour and
  API changes. They need the owner's approval before they are built (`AGENTS.md`, "The owner decides
  database, API, behaviour and risk changes").
- Stats come from Axiom only, over the last 30 days (LG-8 in `docs/decisions/register.md`). A page
  shows no count older than that, and none from the database. A stats page that needs an older or
  exact count from the database (stories submitted, approved, removed) is a question for the owner
  (the `writing-a-decision-doc` skill); do not build it.
- "What a chart may show" in the skill applies unchanged: no story, address, visit or token; accounts
  listed in one agreed place only. A page that staff open is still a page of stats.
- The page is mobile-first and works from 320 px to 1920 px and wider (`apps/web/AGENTS.md`). On a
  phone the headline numbers stack in one column in their order of importance, a chart keeps its
  title and unit above it, and a table scrolls sideways inside its own box.
- Colour carries a state only, and never alone: a number past its threshold also gets words or an
  icon. Use the colours in `libs/web-ui`.
- The site promises no engagement numbers in public. A stats page is for staff, behind sign-in.

## The same checks

- Write the page's charts as data (a list of charts with `id`, `type`, `title`, `question`, `unit`,
  `query` (the Axiom query behind it), and `layout`), and render from that list. Then the definition
  check reads it: export the list as JSON in the shape below and run
  `node .agents/skills/building-dashboards/scripts/check.mjs --model <file>`.

  ```json
  {
    "dashboards": [
      {
        "name": "Site use",
        "question": "Are more people finding and sharing stories than last week?",
        "window": "7d",
        "grid": 12,
        "charts": [
          {
            "id": "searches",
            "type": "Statistic",
            "title": "Searches (per day)",
            "question": "How many searches do people make each day?",
            "unit": "per day",
            "query": "the Axiom query",
            "layout": { "x": 0, "y": 0, "w": 4, "h": 4 },
            "options": { "showChart": true }
          }
        ]
      }
    ]
  }
  ```

- Step 8 of the skill (real data) is a test against seeded data: each chart renders with more than
  one point, and the page shows a plain "nothing yet" line, not an empty box, when a query returns
  no rows.
- Step 9 (look as the reader) is a Playwright screenshot at 320 px and at 1280 px, opened and read
  before the pull request is marked ready.
