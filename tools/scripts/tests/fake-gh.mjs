// A fake `gh api` for the ticket job tests (ticket-jobs.test.mjs): it answers the calls the jobs make
// from a JSON state file (FAKE_GH_STATE) and applies their writes to it, so a test can run a job twice
// and see what the second run finds. Every write is also listed in state.writes.
//
// State: { issues: [{ number, title, body, state, state_reason?, closed_at?, created_at?, last_edited_at? }],
//          comments: { <number>: [{ id, body, updated_at? }] },
//          labels: [names], alerts?: { dependabot: [...], 'code-scanning': [...] },
//          fail?: 'read' | 'write', writes: [] }
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(file, 'utf8'));
state.comments ??= {};
state.labels ??= [];
state.writes ??= [];

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const method = flag('--method') ?? 'GET';
const path = args.find((a) => a.startsWith('repos/')) ?? args[1];
const route = path.replace(/^repos\/[^/]+\/[^/]+\//, '').replace(/\?.*$/, '');
const slurp = args.includes('--slurp');

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
const out = (value) => {
  process.stdout.write(JSON.stringify(slurp ? [value] : value));
};
const save = () => writeFileSync(file, JSON.stringify(state, null, 2));
const issue = (n) => state.issues.find((i) => i.number === Number(n));

if (method === 'GET') {
  if (state.fail === 'read') fail('HTTP 404: Not Found');
  let m;
  if (route === 'graphql') {
    // The one GraphQL read: when a ticket's text was written (github.mjs, bodyWrittenAt).
    const n = args.find((a) => a.startsWith('number='))?.slice(7);
    const { created_at: createdAt, last_edited_at: lastEditedAt = null } =
      issue(n);
    out({ data: { repository: { issue: { createdAt, lastEditedAt } } } });
  } else if (route === 'issues') out(state.issues);
  else if ((m = route.match(/^(dependabot|code-scanning)\/alerts$/)))
    out(state.alerts?.[m[1]] ?? []);
  else if (route === 'labels') out(state.labels.map((name) => ({ name })));
  else if ((m = route.match(/^issues\/(\d+)\/comments$/)))
    out(state.comments[m[1]] ?? []);
  else if ((m = route.match(/^issues\/(\d+)$/)) && !issue(m[1]))
    fail('HTTP 404: Not Found');
  else if (m) out(issue(m[1]));
  else fail(`fake gh: no GET route ${route}`);
} else {
  if (state.fail === 'write') fail('HTTP 403: Forbidden');
  const body = JSON.parse(readFileSync(0, 'utf8'));
  state.writes.push({ method, route, body });
  let m;
  let result = {};
  if (method === 'POST' && route === 'issues') {
    const number = Math.max(0, ...state.issues.map((i) => i.number)) + 1;
    result = { number, state: 'open', body: '', ...body };
    state.issues.push(result);
  } else if (method === 'POST' && route === 'labels')
    state.labels.push(body.name);
  else if (
    (m = route.match(/^issues\/(\d+)\/comments$/)) &&
    method === 'POST'
  ) {
    const id =
      Math.max(
        0,
        ...Object.values(state.comments)
          .flat()
          .map((c) => c.id),
      ) + 1;
    result = { id, body: body.body };
    (state.comments[m[1]] ??= []).push(result);
  } else if (
    (m = route.match(/^issues\/comments\/(\d+)$/)) &&
    method === 'PATCH'
  ) {
    const c = Object.values(state.comments)
      .flat()
      .find((x) => x.id === Number(m[1]));
    if (!c) fail('HTTP 404: Not Found');
    c.body = body.body;
  } else if (
    (m = route.match(/^issues\/(\d+)\/labels$/)) &&
    method === 'POST'
  ) {
    const i = issue(m[1]);
    i.labels = [...new Set([...(i.labels ?? []), ...body.labels])];
  } else if ((m = route.match(/^issues\/(\d+)$/)) && method === 'PATCH')
    Object.assign(
      issue(m[1]),
      body,
      body.state === 'open' ? { closed_at: null } : {},
    );
  else fail(`fake gh: no ${method} route ${route}`);
  save();
  out(result);
}
