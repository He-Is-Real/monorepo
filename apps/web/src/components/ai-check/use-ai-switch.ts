'use client';

import { useEffect, useState } from 'react';
import type { ApiUser } from '@/lib/api-user';

/** api-admin's `AiCheck`: what is sent to the AI now. */
export interface AiSwitch {
  ratesSubmittedStories: boolean;
  ratesTestStories: boolean;
}

/** Not known: a check is offered, and api-admin refuses it with why if it is off. */
export const NOT_KNOWN: AiSwitch = {
  ratesSubmittedStories: true,
  ratesTestStories: true,
};

/** Whether the AI check is on, read once; undefined until the answer. */
export function useAiSwitch(client: ApiUser): AiSwitch | undefined {
  const [read, setRead] = useState<AiSwitch>();
  useEffect(() => {
    let stopped = false;
    const answered = (now: AiSwitch) => {
      if (!stopped) setRead(now);
    };
    client.get<AiSwitch>('/v1/admin/ai-check').then(
      ({ data }) => answered(data ?? NOT_KNOWN),
      () => answered(NOT_KNOWN),
    );
    return () => {
      stopped = true;
    };
  }, [client]);
  return read;
}
