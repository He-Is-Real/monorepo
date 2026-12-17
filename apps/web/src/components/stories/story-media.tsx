import Image from 'next/image';
import type { CSSProperties } from 'react';
import { audioSize, IMAGE_ALT } from '@/lib/shape';
import { PlayerFrame } from './player-frame';
import type { PublicStory } from '@/lib/public-stories';

// api-public-read signs every media link (Bunny token auth); web shows them as given.
// Pages render per request (`no-store`), so a page never holds a link older than the API's.
// Nothing plays on its own (REQ-BRW-030): the URL tells the player `autoplay=false`. `allow` still
// delegates autoplay, so a transcript paragraph's time can start it unmuted by Player.js
// (REQ-TRN-014) before anyone has touched the frame.

export const PLAYER_ALLOW = 'encrypted-media; picture-in-picture; fullscreen';
/**
 * The shortest box for Bunny's player, so its controls (AGENTS.md: 44 px targets) and its open
 * settings menu fit. `player-head.html` (infra/terraform/modules/bunny) stops the closed menu
 * from squeezing the buttons out of the frame; dev's behavioural tests measure the real player.
 */
export const PLAYER_MIN_HEIGHT = 184;

/**
 * The signed player URL with autoplay and preload off, or `null` if it isn't http(s). A card's
 * player (card-player.tsx) asks for `autoplay`: it opens only when someone presses play.
 * `speed`: Bunny's playback-speed menu, for moderators (M3 task 3.2); the public player has none.
 */
export function playerSrc(
  playbackUrl: string,
  {
    autoplay = false,
    speed = false,
  }: { autoplay?: boolean; speed?: boolean } = {},
): string | null {
  let url: URL;
  try {
    url = new URL(playbackUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // The token covers only the video and expiry, so player options can be added.
  url.searchParams.set('autoplay', String(autoplay));
  url.searchParams.set('preload', String(autoplay));
  if (speed) url.searchParams.set('showSpeed', 'true');
  return url.toString();
}

/**
 * A story's player (video, audio) or image, above its text. Nothing without a signed URL.
 * `speedMenu`: the player's playback-speed menu (the moderators' review page).
 */
export function StoryMedia({
  story,
  speedMenu = false,
}: {
  story: Pick<PublicStory, 'title' | 'media' | 'image'>;
  speedMenu?: boolean;
}) {
  const media = story.media?.[0]; // `media` may be absent (isPublicStory allows it)
  const src = media?.playbackUrl
    ? playerSrc(media.playbackUrl, { speed: speedMenu })
    : null;
  if (media && src) {
    const isVideo = media.format === 'video';
    // The player keeps the real shape, no taller than most of the screen: a video's, or an audio
    // file's thumbnail's (Joel, 2026-10-24), so the picture before playing has no bands. Never
    // shorter than the player's controls need (a very wide box on a phone).
    const size = isVideo
      ? media.width && media.height
        ? { width: media.width, height: media.height }
        : null
      : audioSize(media.width, media.height);
    const style: CSSProperties = size
      ? {
          aspectRatio: `${size.width} / ${size.height}`,
          width: `min(100%, calc(75svh * ${size.width} / ${size.height}))`,
          minHeight: PLAYER_MIN_HEIGHT,
          minWidth: 0, // or aspect-ratio turns the min-height into a wider minimum width
        }
      : { minHeight: PLAYER_MIN_HEIGHT };
    return (
      <div
        data-player=""
        data-story-media=""
        className={`relative mx-auto mt-6 overflow-hidden first:mt-0 rounded-lg bg-media ${
          size ? '' : 'aspect-video w-full'
        }`}
        style={style}
      >
        <PlayerFrame
          src={src}
          title={`${isVideo ? 'Video' : 'Audio'}: ${story.title}`}
          allow={`autoplay; ${PLAYER_ALLOW}`}
          allowFullScreen
          loading="lazy"
          className="absolute inset-0 block h-full w-full border-0"
        />
      </div>
    );
  }
  const image = story.image;
  if (image?.url) {
    return (
      <Image
        data-story-media=""
        src={image.url}
        alt={IMAGE_ALT}
        width={image.width}
        height={image.height}
        unoptimized
        className="mx-auto mt-6 h-auto max-h-[75svh] first:mt-0 w-auto max-w-full rounded-lg object-contain"
      />
    );
  }
  return null;
}
