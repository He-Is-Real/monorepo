import type { ReactElement } from 'react';
import { render, screen } from '@testing-library/react';
import { type Guides, readGuides } from './guides';
import GetReadyPage from './page';

jest.mock('./guides', () => ({ readGuides: jest.fn() }));
jest.mock('next/cache', () => ({ cacheLife: jest.fn() }));
// Per request, never the saved copy.
jest.mock('@/lib/page-cache', () => ({
  cachedPage: (_path: string, _saved: unknown, perRequest: () => unknown) =>
    perRequest(),
}));

/** The page with these topics, its server component awaited as the server does. */
async function open(topics: Guides['topics']) {
  jest.mocked(readGuides).mockResolvedValue({
    guidelines: '## Lighting\n\nFace a window.',
    questions: '1. What changed?',
    topics,
  });
  const page = GetReadyPage() as ReactElement<{ keep: boolean }>;
  const GetReady = page.type as (props: {
    keep: boolean;
  }) => Promise<ReactElement>;
  render(await GetReady(page.props));
}

const starterTopics = () =>
  screen.queryByRole('heading', { name: 'Starter topics' });

// Here rather than end to end: the browser tests' api always has highlighted themes.
describe('the starter topics on Get ready', () => {
  it('are hidden while no theme is highlighted, and the other guides stay (REQ-BRW-098)', async () => {
    await open([]);
    expect(starterTopics()).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Preparation guidelines' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Questions to guide you' }),
    ).toBeTruthy();
  });

  it('are the highlighted themes when there are some (REQ-BRW-095)', async () => {
    await open([{ id: 'hope', name: 'Hope' }]);
    expect(starterTopics()).not.toBeNull();
    expect(screen.getByText('Hope')).toBeTruthy();
  });
});
