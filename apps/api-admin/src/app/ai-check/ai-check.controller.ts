import { Controller, Get, Headers, Inject, Res } from '@nestjs/common';
import {
  mayRate,
  RATING_QUEUE,
  type RatingQueue,
} from '@heisreal/rating-queue';
import { RequiresRole } from '@heisreal/roles';
import type { Response } from 'express';
import { conditional } from './answers';

/**
 * api-admin.yaml, tag AiCheck: what the check's switch lets through now, so a page can say "off"
 * before a button is pressed. Nothing else about how the check is set up is answered (AICB-1).
 */
@Controller('v1/admin/ai-check')
export class AiCheckController {
  constructor(@Inject(RATING_QUEUE) private readonly queue: RatingQueue) {}

  @Get()
  @RequiresRole('Moderator')
  getAiCheck(
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    return conditional(
      res,
      {
        ratesSubmittedStories: mayRate(this.queue.mode, 'story'),
        ratesTestStories: mayRate(this.queue.mode, 'testStory'),
      },
      ifNoneMatch,
    );
  }
}
