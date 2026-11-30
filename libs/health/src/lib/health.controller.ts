import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { NoRoleRequired } from '@heisreal/roles';
import {
  AvailableWithoutDatabase,
  DatabaseHealthService,
  DatabaseStatus,
} from '@heisreal/database';
import { currentEvent } from '@heisreal/logging/event';
import type { Response } from 'express';
import { SERVICE_NAME } from './health.constants';

/** Matches the `Health` schema in the OpenAPI contracts (components.yaml). */
export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  db: DatabaseStatus;
}

// api-admin requires a role decision on every route, this probe included.
@NoRoleRequired('health probe for Cloud Run and uptime checks')
// It reports the database's state itself, so it answers during a restart too.
@AvailableWithoutDatabase()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(SERVICE_NAME) private readonly service: string,
    private readonly database: DatabaseHealthService,
  ) {}

  /**
   * Readiness: 200 when the database is reachable with this service's credentials, 503 otherwise.
   * A 503 is recorded on the request's event the way ProblemFilter records every other answer
   * while the database is away (`outcome: "restarting"`, `error.code: "service_restarting"`):
   * this route answers itself, so the filter never sees it.
   */
  @Get()
  async get(
    @Res({ passthrough: true }) res: Response,
  ): Promise<HealthResponse> {
    const db = await this.database.check();
    if (db === 'down') {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
      currentEvent()?.fail(
        {
          type: 'DatabaseUnavailable',
          code: 'service_restarting',
          retriable: true,
        },
        'restarting',
      );
    }
    return {
      status: db === 'up' ? 'ok' : 'degraded',
      service: this.service,
      db,
    };
  }
}
