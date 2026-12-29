'use client';

import { buttonVariants, Icon, Tabs, tabId, Text } from '@heisreal/web-ui';
import { DropZone } from './drop-zone';
import type { Photo, Prepared } from './picture-file';
import type { Phase, Shown } from './picture-state';
import type { StoryFormat } from './share-api';
import { VideoMoment } from './thumbnail-crop';
import { useTitleFirst } from './title-first';

/**
 * What the picture panel (image-panel.tsx) shows: the picture at its real shape and its file's
 * name, the chooser (or, for a video's thumbnail, the wait for its shape, or "A moment from your
 * video"), its buttons, and the lines that say where it stands.
 */

// The library's button looks, on plain buttons and links; their words wrap at large
// text sizes rather than widening the page.
const primary = buttonVariants({ wrap: true });
const secondary = buttonVariants({ variant: 'outline', wrap: true });

/** The picture at its real shape, never wider than the panel or taller than most of the screen. */
function Picture({
  src,
  width,
  height,
  alt,
}: {
  src: string | null;
  width: number;
  height: number;
  alt: string;
}) {
  return (
    <div
      data-picture-preview=""
      className="overflow-hidden rounded-lg bg-surface"
      style={{
        aspectRatio: `${width} / ${height}`,
        width: `min(100%, calc(50svh * ${width} / ${height}))`,
      }}
    >
      {src && (
        // A blob: or signed link the optimiser can't fetch, at a size already known.
        <img
          src={src}
          alt={alt}
          width={width}
          height={height}
          className="block h-full w-full object-cover"
        />
      )}
    </div>
  );
}

/** The picture shown, and the name of the file attached or being cut. */
export function PictureShown({
  shown,
  cropping,
  noun,
}: {
  shown: {
    src: string | null;
    width: number;
    height: number;
    name: string | null;
  } | null;
  cropping: Photo | null;
  noun: string;
}) {
  return (
    <>
      {shown && (
        <Picture
          src={shown.src}
          width={shown.width}
          height={shown.height}
          alt={`Your ${noun}`}
        />
      )}
      {(shown?.name || cropping) && (
        <p data-attached-name="" className="[overflow-wrap:anywhere]">
          <Text as="span" size="inherit" weight="bold">
            {cropping ? 'Chosen:' : 'Attached:'}
          </Text>{' '}
          {cropping ? cropping.file.name : shown?.name}
        </p>
      )}
    </>
  );
}

/** Drag and drop or choose a photo; off while a picture is prepared or sent. */
export function PictureChooser({
  format,
  noun,
  another,
  hint,
  busy,
  fileInput,
  onFile,
}: {
  format: StoryFormat;
  noun: string;
  /** A picture is shown or being cut: this one would replace it. */
  another: boolean;
  /** Nothing chosen yet: what photos it takes. */
  hint: boolean;
  busy: boolean;
  fileInput: React.RefObject<HTMLInputElement | null>;
  onFile: (file: File | undefined) => void;
}) {
  const { waits, why } = useTitleFirst();
  const greyed = busy || waits;
  return (
    <DropZone
      // Like the chooser, which is off while a picture is prepared or sent.
      onFile={(file) => {
        if (!busy) onFile(file);
      }}
    >
      <Text tone="quiet">
        {another
          ? `Want to use a different ${noun}? Drag it here, or`
          : 'Drag it here, or'}
      </Text>
      <label
        className={`${another || waits ? secondary : primary} cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring ${greyed ? 'pointer-events-none opacity-60' : ''}`}
      >
        {another ? `Choose another ${noun}` : `Choose a ${noun}`}
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
          className="sr-only"
          disabled={greyed}
          aria-describedby={why}
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            onFile(chosen);
          }}
        />
      </label>
      {hint && (
        <Text size="small" tone="quiet">
          {format === 'video'
            ? 'A JPEG, PNG or WebP photo. We cut it to your video’s shape, and remove the photo’s hidden details, such as where it was taken, before it leaves your device.'
            : 'A JPEG, PNG or WebP photo, no more than 3 times as wide as it is tall (or as tall as it is wide). We remove the photo’s hidden details, such as where it was taken, before it leaves your device.'}
        </Text>
      )}
    </DropZone>
  );
}

/** A video's thumbnail waits for the video's shape: why, and when it will be asked for. */
export function ThumbnailWaiting({ inTab }: { inTab: boolean }) {
  return (
    <Text tone="quiet" data-thumbnail-waiting="">
      {inTab
        ? 'We can’t read your video’s shape in this browser, so we’ll ask for your thumbnail once our video host has it ready (usually a few minutes). You can carry on with your story and come back to this step.'
        : 'We’ll ask for your thumbnail once our video host has your video ready (usually a few minutes), so it can be cut to your video’s shape. You can carry on with your story and come back to this step.'}
    </Text>
  );
}

/** A video's thumbnail from a picture or from a moment of this tab's video. */
export function ThumbnailFrom({
  tab,
  setTab,
  video,
  busy,
  onMoment,
  chooser,
}: {
  tab: 'picture' | 'moment';
  setTab: (tab: 'picture' | 'moment') => void;
  video: File;
  busy: boolean;
  onMoment: (
    frame: HTMLVideoElement,
    rect: { x: number; y: number; width: number; height: number },
    name: string,
  ) => void;
  chooser: React.ReactNode;
}) {
  return (
    <div>
      <Tabs
        label="Thumbnail from"
        idBase="thumbnail"
        panelId="thumbnail-panel"
        value={tab}
        onValueChange={setTab}
        items={[
          { value: 'picture', label: 'A picture' },
          { value: 'moment', label: 'A moment from your video' },
        ]}
      />
      <div
        id="thumbnail-panel"
        role="tabpanel"
        aria-labelledby={tabId('thumbnail', tab)}
        className="pt-4"
      >
        {tab === 'moment' ? (
          <VideoMoment file={video} busy={busy} onUse={onMoment} />
        ) : (
          chooser
        )}
      </div>
    </div>
  );
}

/** Try again, Replace with my picture, Change how it's cropped, and Remove (or Keep the earlier one). */
export function PictureButtons({
  phase,
  pending,
  recrop,
  attached,
  busy,
  noun,
  onAdd,
  onRecrop,
  onRemove,
}: {
  phase: Phase;
  pending: Prepared | null;
  /** The thumbnail shown was cut here and can be cut again. */
  recrop: boolean;
  attached: Shown | null;
  busy: boolean;
  noun: string;
  onAdd: (picture: Prepared, granted: boolean) => void;
  onRecrop: () => void;
  onRemove: () => void;
}) {
  const { waits, why } = useTitleFirst();
  return (
    <div className="flex flex-wrap gap-3">
      {phase.at === 'preview' && (
        <button
          type="button"
          className={primary}
          onClick={() => onAdd(phase.picture, phase.granted)}
        >
          Try again
        </button>
      )}
      {phase.at === 'done' && pending && (
        <button
          type="button"
          className={primary}
          onClick={() => onAdd(pending, false)}
        >
          Replace with my {noun}
        </button>
      )}
      {recrop && (
        <button
          type="button"
          className={secondary}
          disabled={busy || waits}
          aria-describedby={why}
          onClick={onRecrop}
        >
          Change how it’s cropped
        </button>
      )}
      <button
        type="button"
        className={secondary}
        disabled={busy}
        onClick={onRemove}
      >
        {phase.at === 'preview' && !phase.granted && attached
          ? `Keep the earlier ${noun}`
          : `Remove ${noun}`}
      </button>
    </div>
  );
}

/** Where the picture stands: being prepared or uploaded, added, or on the story unfinished; and any notice or problem. */
export function PictureStatus({
  phase,
  pending,
  notice,
  problem,
  noun,
}: {
  phase: Phase;
  pending: Prepared | null;
  notice: string | null;
  problem: React.ReactNode;
  noun: string;
}) {
  return (
    <>
      {phase.at === 'reading' && (
        <Text size="small" tone="quiet" role="status">
          Preparing your {noun}…
        </Text>
      )}
      {phase.at === 'sending' && (
        <Text size="small" tone="quiet" role="status">
          Uploading your {noun}…
        </Text>
      )}
      {phase.at === 'done' && !pending && phase.arrived && (
        <Text size="small" weight="bold" role="status">
          <Icon
            name="check"
            className="mr-1 inline-block size-4 align-[-0.125em]"
          />
          {noun[0].toUpperCase()}
          {noun.slice(1)} added. You can continue.
        </Text>
      )}
      {phase.at === 'done' && !pending && !phase.arrived && (
        <Text size="small" weight="bold" role="status">
          Your story has this {noun}, but it didn’t finish uploading. Choose it
          again, or remove it.
        </Text>
      )}
      {notice && (
        <Text size="small" tone="quiet" role="status">
          {notice}
        </Text>
      )}
      {problem && (
        <Text role="alert" tone="danger">
          {problem}
        </Text>
      )}
    </>
  );
}
