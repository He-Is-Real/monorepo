import { render } from '@testing-library/react';
import { staffProblem } from './staff-problem';

// A browser test can't make Clerk fail to give a token: the e2e site has a stand-in for it.
it('an error from the browser says its kind, never its words, which nothing has cleaned (REQ-ERR-052)', () => {
  const err = new TypeError('no session for sk_test_abc');
  const { container } = render(
    <p>{staffProblem(err, 'The limits couldn’t be saved.')}</p>,
  );
  expect(container.textContent).toMatch(
    /^The limits couldn’t be saved\. TypeError\.Reference: /,
  );
});
