/// <reference lib="dom" />
// DOM types: the caption check runs inside Bunny's player page.
import { expect, test } from '@heisreal/policy-watch';
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
// The signing functions alone: the package's index pulls in Nest, which Playwright can't load.
import {
  signCdnUrl,
  signEmbedUrl,
} from '../../../libs/story-cards/src/lib/bunny-tokens';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import BUNNY_MEDIA from '../src/app/bunny-media.json';
import { DEV_PROJECT } from '../src/app/config';
import { WEB_URL } from './playwright.config';

// A caption file at Bunny needs the same signed link as the video (TC11). Bunny's own edge
// rule `allow_captions` switches the Stream pull zone's token check off for `.vtt`; ours
// (`bunnynet_pullzone_edgerule.stream_captions_token`, modules/bunny) switches it back on.
// Developer-run (`pnpm nx run dev-seed:upload-spike`): it reads the Stream library key and the
// token key, which CI's behavioural job can't. Needs ffmpeg with libx264 and your gcloud ADC.
//
// It makes a throwaway video in the dev library (a 6-second test picture), adds a caption track
// through Bunny's API, and deletes the video at the end, whatever happened. Bunny's encoding
// queue for the dev library can take about 20 minutes, hence the long wait.
const STREAM_API = `https://video.bunnycdn.com/library/${BUNNY_MEDIA.libraryId}`;
const CAPTION = 'Throwaway caption for the signed link check';
const VTT = `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${CAPTION}\n`;
const ENCODING_WAIT_MS = 30 * 60_000;
// Bunny's Stream zone refuses requests without a referrer from the player.
const headers = { referer: `${WEB_URL}/` };

let libraryKey: string;
let tokenKey: string;

async function secret(name: string) {
  const [version] = await new SecretManagerServiceClient().accessSecretVersion({
    name: `projects/${DEV_PROJECT}/secrets/${name}/versions/latest`,
  });
  const value = version.payload?.data?.toString() ?? '';
  expect(value, name).not.toBe('');
  return value;
}

test.beforeAll(async () => {
  libraryKey = await secret('bunny-stream-api-key');
  tokenKey = await secret('bunny-stream-token-key');
});

const stream = (
  path: string,
  init: { method?: string; body?: BodyInit; type?: string } = {},
) =>
  fetch(`${STREAM_API}${path}`, {
    method: init.method ?? 'GET',
    body: init.body,
    redirect: 'error',
    headers: {
      AccessKey: libraryKey,
      Accept: 'application/json',
      ...(init.type ? { 'content-type': init.type } : {}),
    },
  });

async function expectOk(res: Response, what: string) {
  expect(res.status, `${what}: ${await res.clone().text()}`).toBe(200);
  return res;
}

/** A URL or playlist with every token hidden. */
const redact = (text: string) =>
  text
    .replace(/token=[^&\s"/]+/g, 'token=…')
    .replace(/bcdn_token=[^&/\s"]+/g, 'bcdn_token=…');

/** Status and body of a caption URL, with the token hidden in messages. */
async function fetchCaption(url: string) {
  const res = await fetch(url, { headers, redirect: 'error' });
  return {
    status: res.status,
    body: res.status === 200 ? await res.text() : '',
  };
}

test('a caption file at Bunny loads only with a signed link, and the player still shows it (REQ-TRN-021)', async ({
  page,
}, info) => {
  test.setTimeout(ENCODING_WAIT_MS + 5 * 60_000);
  const clip = info.outputPath('clip.mp4');
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=320x240:rate=25',
    '-t',
    '6',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);

  const created = await expectOk(
    await stream('/videos', {
      method: 'POST',
      type: 'application/json',
      body: JSON.stringify({ title: 'Throwaway: caption signed-link check' }),
    }),
    'creating the throwaway video',
  );
  const videoId = ((await created.json()) as { guid: string }).guid;
  console.log(`throwaway video ${videoId}`);
  try {
    await expectOk(
      await stream(`/videos/${videoId}`, {
        method: 'PUT',
        type: 'application/octet-stream',
        body: readFileSync(clip),
      }),
      'uploading the clip',
    );
    await expectOk(
      await stream(`/videos/${videoId}/captions/en`, {
        method: 'POST',
        type: 'application/json',
        body: JSON.stringify({
          srclang: 'en',
          label: 'English',
          captionsFile: Buffer.from(VTT).toString('base64'),
        }),
      }),
      'adding the caption track',
    );
    const video = async () =>
      (await (await stream(`/videos/${videoId}`)).json()) as {
        status: number;
        playlistUrl: string;
      };
    const host = new URL((await video()).playlistUrl).host;
    const path = `${videoId}/captions/en.vtt`;
    const expires = Math.floor(Date.now() / 1000) + 60 * 60;

    // Without a signed link, or with a forged one, Bunny refuses the caption file, as it refuses
    // the playlist. The file is on Bunny's storage within moments; poll past that.
    await expect
      .poll(
        async () => (await fetchCaption(`https://${host}/${path}`)).status,
        {
          message: 'the caption file without a token',
          timeout: 3 * 60_000,
          intervals: [10_000],
        },
      )
      .toBe(403);
    expect(
      (
        await fetchCaption(
          `https://${host}/${path}?token=HS256-forged&expires=${expires}`,
        )
      ).status,
      'the caption file with a forged token',
    ).toBe(403);
    expect(
      (await fetchCaption(`https://${host}/${videoId}/playlist.m3u8`)).status,
      'the playlist without a token',
    ).toBe(403);

    // With a link signed as api-public-read signs the thumbnail, it loads.
    const signed = await fetchCaption(
      signCdnUrl(host, path, tokenKey, expires)!,
    );
    expect(signed.status, 'the caption file with a signed link').toBe(200);
    expect(signed.body).toContain(CAPTION);

    // In Bunny's player, opened with a signed embed link as the story page opens it, the
    // captions still show. The player needs the encoded video.
    await expect
      .poll(async () => (await video()).status, {
        message: `Bunny encoding the throwaway video (status 4 = finished) within ${ENCODING_WAIT_MS / 60_000} minutes`,
        timeout: ENCODING_WAIT_MS,
        intervals: [30_000],
      })
      .toBe(4);
    // TC12: with "captions in the HLS playlist" on, the signed master playlist lists the track.
    // Bunny may write the playlist's subtitle entry a little after encoding: poll for it.
    let master = { status: 0, body: '' };
    let listed = true;
    await expect(async () => {
      master = await fetchCaption(
        signCdnUrl(host, `${videoId}/playlist.m3u8`, tokenKey, expires)!,
      );
      expect(master.status).toBe(200);
      expect(master.body).toMatch(/#EXT-X-MEDIA:TYPE=SUBTITLES/);
    })
      .toPass({ timeout: 10 * 60_000, intervals: [30_000] })
      .catch(() => (listed = false));
    console.log(`master playlist (${master.status}):\n${redact(master.body)}`);
    // The thumbnail with a signed link, as api-public-read signs it, still loads.
    const thumbnail = await fetch(
      signCdnUrl(host, `${videoId}/thumbnail.jpg`, tokenKey, expires)!,
      { headers, redirect: 'error' },
    );
    expect(thumbnail.status, 'the thumbnail with a signed link').toBe(200);

    // Every request the player makes to the Stream CDN host, tokens hidden.
    const playerRequests: string[] = [];
    const captionResponses: number[] = [];
    const segmentResponses: number[] = [];
    page.on('response', (r) => {
      const url = new URL(r.url());
      if (url.host !== host) return;
      const signedHow = url.searchParams.has('token')
        ? 'query token'
        : /bcdn_token=/.test(url.pathname)
          ? 'path token'
          : 'no token';
      playerRequests.push(
        `${r.status()} ${redact(url.pathname)} (${signedHow})`,
      );
      if (/\.vtt$|\/captions\//.test(url.pathname))
        captionResponses.push(r.status());
      if (/\.ts$|\.m4s$/.test(url.pathname)) segmentResponses.push(r.status());
    });
    await page.setExtraHTTPHeaders(headers);
    await page.goto(
      signEmbedUrl(BUNNY_MEDIA.libraryId, videoId, tokenKey, expires)!,
    );
    await page.locator('media-play-button').first().click();
    await page.locator('media-captions-button').first().click();
    let cues: string[] = [];
    try {
      await expect
        .poll(
          async () =>
            (cues = await page.evaluate(() =>
              (() => {
                // The player's <video> sits inside media-chrome's shadow roots.
                const found: HTMLVideoElement[] = [];
                const walk = (r: Document | ShadowRoot) =>
                  r.querySelectorAll('*').forEach((e) => {
                    if (e instanceof HTMLVideoElement) found.push(e);
                    if (e.shadowRoot) walk(e.shadowRoot);
                  });
                walk(document);
                const v = found[0];
                // The caption runs 0-5 s: hold the picture at 2 s.
                if (v && (v.currentTime > 4 || v.ended)) v.currentTime = 2;
                v?.pause();
                return found.flatMap((x) => Array.from(x.textTracks));
              })()
                .flatMap((t) => Array.from(t.cues ?? []))
                .map((c) => (c as VTTCue).text),
            )),
          { message: "the caption cues in Bunny's player", timeout: 30_000 },
        )
        .toContain(CAPTION);
    } finally {
      await page.screenshot({ path: info.outputPath('player.png') });
      const tracks = await page.evaluate(() =>
        (() => {
          // The player's <video> sits inside media-chrome's shadow roots.
          const found: HTMLVideoElement[] = [];
          const walk = (r: Document | ShadowRoot) =>
            r.querySelectorAll('*').forEach((e) => {
              if (e instanceof HTMLVideoElement) found.push(e);
              if (e.shadowRoot) walk(e.shadowRoot);
            });
          walk(document);
          const v = found[0];
          // The caption runs 0-5 s: hold the picture at 2 s.
          if (v && (v.currentTime > 4 || v.ended)) v.currentTime = 2;
          v?.pause();
          return found.flatMap((x) => Array.from(x.textTracks));
        })().map(
          (t) =>
            `${t.kind}/${t.language}/${t.label}/${t.mode}/${t.cues?.length ?? 0} cues`,
        ),
      );
      console.log(
        `player text tracks: ${JSON.stringify(tracks)}; cues: ${redact(JSON.stringify(cues))}`,
      );
      console.log(`player requests:\n${playerRequests.join('\n')}`);
    }
    expect(listed, 'a subtitle track in the signed master playlist').toBe(true);
    expect(
      captionResponses.length,
      'the player fetched the captions',
    ).toBeGreaterThan(0);
    expect(captionResponses.every((s) => s === 200)).toBe(true);
    expect(
      segmentResponses.length,
      'the player fetched video segments',
    ).toBeGreaterThan(0);
    expect(segmentResponses.every((s) => s === 200)).toBe(true);
  } finally {
    const deleted = await stream(`/videos/${videoId}`, { method: 'DELETE' });
    console.log(`throwaway video ${videoId} deleted: ${deleted.status}`);
  }
});
