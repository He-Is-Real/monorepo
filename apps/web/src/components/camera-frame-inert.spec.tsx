import React from 'react';
import { render } from '@testing-library/react';
import { CameraFrame } from '@heisreal/web-ui';

// While a CameraFrame fills a phone's screen, the page outside it is inert. Two frames at once
// (one opening as another goes) must not make each other's page live again: the newest frame is
// never inert, and the page comes back only when the last frame goes (Codex review of #473,
// round 1). The e2e suite can't open two recorders, so this runs here.

beforeAll(() => {
  // A phone: narrower than 640 px.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});

/** Whether the element is inside an inert part of the page. */
const inert = (el: Element) => {
  for (let n: Element | null = el; n; n = n.parentElement)
    if (n.hasAttribute('inert') || (n as HTMLElement).inert === true)
      return true;
  return false;
};

const frame = (label: string) => (
  <CameraFrame label={label} controls={<button type="button">{label}</button>}>
    <span />
  </CameraFrame>
);

it('with two full-screen frames, the newest is live and the page stays inert until the last goes (REQ-LOOK-051)', () => {
  const page = document.createElement('button');
  page.textContent = 'Covered';
  document.body.append(page);
  const first = render(frame('First'));
  const second = render(frame('Second'));
  const button = (name: string) =>
    document.querySelector(`[aria-label="${name}"] button`) as Element;
  expect(inert(page)).toBe(true);
  expect(inert(button('Second'))).toBe(false);
  // The first goes while the second is still open: the page stays out of reach.
  first.unmount();
  expect(inert(page)).toBe(true);
  expect(inert(button('Second'))).toBe(false);
  // The last goes: everything is live again.
  second.unmount();
  expect(inert(page)).toBe(false);
  expect(document.querySelectorAll('[inert]')).toHaveLength(0);
  page.remove();
});

it('a modal dialog that opens in the covered page while a frame fills the screen gets focus once the page is live again (REQ-LOOK-051)', async () => {
  const covered = document.createElement('div');
  document.body.append(covered);
  const view = render(frame('Recorder'));
  expect(inert(covered)).toBe(true);
  // A dialog opens in the covered part; its own first focus found it inert, so focus is nowhere.
  const dialog = document.createElement('dialog');
  const yes = document.createElement('button');
  yes.textContent = 'Yes';
  dialog.append(yes);
  covered.append(dialog);
  (document.activeElement as HTMLElement | null)?.blur();
  // jsdom has no modal dialogs (no showModal, no `:modal`): the browser's answer stands in.
  const query = document.querySelector.bind(document);
  const modal = jest
    .spyOn(document, 'querySelector')
    .mockImplementation((selector: string) =>
      selector === 'dialog:modal' && dialog.open ? dialog : query(selector),
    );
  dialog.setAttribute('open', '');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(inert(dialog)).toBe(false);
  expect(document.activeElement).toBe(yes);
  modal.mockRestore();
  view.unmount();
  covered.remove();
});
