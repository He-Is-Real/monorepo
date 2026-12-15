/**
 * A service start-up whose port is already taken, run as its own process by
 * `failed-to-start.spec.ts` (SB27): the services' main.ts bootstrap (`START_UP_OPTIONS`,
 * `failedToStart`, then `listen` and its `failedToListen`) with a module that starts fine. The
 * port is held by this process before the app asks for it.
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createServer } from 'node:net';
import {
  failedToListen,
  failedToStart,
  START_UP_OPTIONS,
} from '../database.module';

class StartsModule {}
Module({})(StartsModule);

async function bootstrap() {
  const taken = createServer();
  await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
  const address = taken.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const app = await NestFactory.create(StartsModule, START_UP_OPTIONS).catch(
    failedToStart,
  );
  app.flushLogs();
  await app.listen(port, '127.0.0.1');
  await app.close();
  taken.close();
}

bootstrap().catch(failedToListen);
