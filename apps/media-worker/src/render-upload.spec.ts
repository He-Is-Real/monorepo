import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BunnyLibrary } from './bunny';
import { FfmpegRenderer, type RenderPass } from './render';

/**
 * The picture video's upload to Bunny (TUS 1.0, as browsers do it, with the writer's one-hour
 * pass: REQ-SHR-105): the worker's real renderer and real fetch against a local server standing in
 * for Bunny's /tusupload, which also serves the story's sound. ffmpeg itself is a stand-in that
 * writes a known file as its output: what is checked is that exactly that file reaches Bunny, in
 * order, with the pass's headers, and that a misbehaving upload server fails the job rather than
 * loop or send the pass elsewhere.
 */
describe('a picture video’s upload to Bunny', () => {
  const VIDEO = '22222222-2222-4222-8222-222222222222';
  const CHUNK = 8 * 1024 ** 2;
  let dir: string;
  let workDir: string;
  let output: Buffer;
  let server: Server;
  let origin: string;
  let elsewhere: Server;
  let elsewhereOrigin: string;
  let reachedElsewhere: string[];
  /** Each TUS request the server saw: method, path and the headers that matter. */
  let requests: {
    method?: string;
    url?: string;
    headers: Record<string, string | undefined>;
  }[];
  let received: Buffer;
  /** How the server answers: per-test overrides of a well-behaved TUS server. */
  let tus: {
    createStatus: number;
    location: string | null;
    /** The most of each PATCH's body the server keeps (it says so through Upload-Offset). */
    keepAtMost: number;
    /** Answer PATCHes with this offset instead of the real one. */
    offsetOverride?: string;
    dropPatch?: boolean;
  };

  const body = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve) => {
      const parts: Buffer[] = [];
      req.on('data', (p: Buffer) => parts.push(p));
      req.on('end', () => resolve(Buffer.concat(parts)));
    });

  const header = (req: IncomingMessage, name: string) => {
    const value = req.headers[name];
    return Array.isArray(value) ? value.join(',') : value;
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'render-upload-spec-'));
    // ffmpeg's stand-in: writes the known output to its last argument (the output file).
    const ffmpeg = join(dir, 'ffmpeg');
    await writeFile(
      ffmpeg,
      '#!/bin/sh\nfor last; do :; done\ncp "$RENDER_SPEC_OUTPUT" "$last"\n',
    );
    await chmod(ffmpeg, 0o755);
    await writeFile(
      join(dir, 'default.jpg'),
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    );

    server = createServer((req, res) => {
      void (async () => {
        if (req.url?.startsWith('/sound/')) {
          res.writeHead(200, { 'content-type': 'video/mp4' });
          res.end('sound');
          return;
        }
        const chunk = await body(req);
        requests.push({
          method: req.method,
          url: req.url,
          headers: {
            tusResumable: header(req, 'tus-resumable'),
            signature: header(req, 'authorizationsignature'),
            expire: header(req, 'authorizationexpire'),
            videoId: header(req, 'videoid'),
            libraryId: header(req, 'libraryid'),
            uploadLength: header(req, 'upload-length'),
            uploadMetadata: header(req, 'upload-metadata'),
            uploadOffset: header(req, 'upload-offset'),
            contentType: header(req, 'content-type'),
          },
        });
        if (req.method === 'POST' && req.url === '/tusupload') {
          res.writeHead(
            tus.createStatus,
            tus.location ? { location: tus.location } : {},
          );
          res.end();
          return;
        }
        if (req.method === 'PATCH' && req.url === '/tusupload/upload-1') {
          if (tus.dropPatch) {
            req.socket.destroy();
            return;
          }
          const offset = Number(header(req, 'upload-offset'));
          const kept = chunk.subarray(0, tus.keepAtMost);
          received = Buffer.concat([received.subarray(0, offset), kept]);
          res.writeHead(204, {
            'upload-offset': tus.offsetOverride ?? String(offset + kept.length),
          });
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      })();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    elsewhere = createServer((req, res) => {
      reachedElsewhere.push(`${req.method} ${req.url}`);
      res.writeHead(204, { 'upload-offset': '1' });
      res.end();
    });
    await new Promise<void>((r) => elsewhere.listen(0, '127.0.0.1', r));
    elsewhereOrigin = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => elsewhere.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    workDir = await mkdtemp(join(dir, 'work-'));
    requests = [];
    reachedElsewhere = [];
    received = Buffer.alloc(0);
    tus = {
      createStatus: 201,
      location: '/tusupload/upload-1',
      keepAtMost: Infinity,
    };
  });
  afterEach(() => vi.unstubAllEnvs());

  /** Renders with ffmpeg's stand-in writing `size` known bytes, and uploads them. */
  async function render(size: number) {
    output = randomBytes(size);
    const file = join(dir, 'output.mp4');
    await writeFile(file, output);
    vi.stubEnv('RENDER_SPEC_OUTPUT', file);
    const pass: RenderPass = {
      renderVideoId: '11111111-1111-4111-8111-111111111111',
      title: '01JABCDEFGHJKMNPQRSTVWXYZ0',
      upload: {
        uploadUrl: `${origin}/tusupload`,
        headers: {
          AuthorizationSignature: 'pass-signature',
          AuthorizationExpire: '1762628400',
          VideoId: '11111111-1111-4111-8111-111111111111',
          LibraryId: '424242',
        },
        expiresAt: '2026-11-08T19:00:00.000Z',
      },
      picture: null,
      pictureUrl: null,
    };
    const result = await new FfmpegRenderer({
      bunny: {
        video: async () => ({ status: 4, availableResolutions: '720p' }),
      } as unknown as BunnyLibrary,
      workDir,
      defaultPicture: join(dir, 'default.jpg'),
      ffmpeg: join(dir, 'ffmpeg'),
    }).render(
      VIDEO,
      pass,
      async (height) => `${origin}/sound/play_${height}p.mp4`,
    );
    // Nothing of the story stays on the machine, however the job ended.
    expect(await readdir(workDir)).toEqual([]);
    return result;
  }

  it('sends exactly the rendered file, in 8 MiB chunks, each with the pass’s headers (REQ-SHR-105)', async () => {
    const size = 2 * CHUNK + 12_345;
    expect(await render(size)).toEqual({ sizeBytes: size });

    expect(received.equals(output)).toBe(true);
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    expect(requests).toEqual([
      {
        method: 'POST',
        url: '/tusupload',
        headers: {
          tusResumable: '1.0.0',
          signature: 'pass-signature',
          expire: '1762628400',
          videoId: '11111111-1111-4111-8111-111111111111',
          libraryId: '424242',
          uploadLength: String(size),
          uploadMetadata: `filetype ${b64('video/mp4')},title ${b64('01JABCDEFGHJKMNPQRSTVWXYZ0')}`,
          uploadOffset: undefined,
          contentType: undefined,
        },
      },
      ...[0, CHUNK, 2 * CHUNK].map((offset) => ({
        method: 'PATCH',
        url: '/tusupload/upload-1',
        headers: {
          tusResumable: '1.0.0',
          signature: 'pass-signature',
          expire: '1762628400',
          videoId: '11111111-1111-4111-8111-111111111111',
          libraryId: '424242',
          uploadLength: undefined,
          uploadMetadata: undefined,
          uploadOffset: String(offset),
          contentType: 'application/offset+octet-stream',
        },
      })),
    ]);
  });

  it('carries on from the offset Bunny says it holds when it kept only part of a chunk (REQ-SHR-105)', async () => {
    tus.keepAtMost = 3 * 1024 ** 2;
    const size = CHUNK + 1000;
    expect(await render(size)).toEqual({ sizeBytes: size });

    expect(received.equals(output)).toBe(true);
    expect(
      requests
        .filter((r) => r.method === 'PATCH')
        .map((r) => r.headers.uploadOffset),
    ).toEqual(['0', String(3 * 1024 ** 2), String(6 * 1024 ** 2)]);
  });

  it('never sends the pass or the file to an upload address on another origin', async () => {
    tus.location = `${elsewhereOrigin}/tusupload/upload-1`;
    expect(await render(1000)).toEqual({ failure: 'upload_refused' });
    expect(reachedElsewhere).toEqual([]);
    expect(requests.map((r) => r.method)).toEqual(['POST']);
  });

  it.each([
    ['answers the create with something other than 201', { createStatus: 200 }],
    ['makes the upload but names no address for it', { location: null }],
    ['never moves its offset on', { offsetOverride: '0' }],
    ['answers an offset that isn’t a number', { offsetOverride: 'soon' }],
  ])(
    'fails the job as refused, without looping, when Bunny %s',
    async (_, override) => {
      Object.assign(tus, override);
      expect(await render(1000)).toEqual({ failure: 'upload_refused' });
      expect(
        requests.filter((r) => r.method === 'PATCH').length,
      ).toBeLessThanOrEqual(1);
    },
  );

  it('fails the job as unreachable when Bunny drops the connection mid-upload', async () => {
    tus.dropPatch = true;
    expect(await render(1000)).toEqual({ failure: 'upload_unreachable' });
  });
});
