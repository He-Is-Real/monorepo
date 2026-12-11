import { useCallback, useEffect, useState } from 'react';
import {
  Field,
  FieldError,
  FieldLabel,
  Input,
  Notice,
  Text,
} from '@heisreal/web-ui';
import type { MediaFacts } from '@/lib/video-shape';
import { ImagePanel, type ThumbnailVideo } from './image-panel';
import { type MyStory, type ShareApi, TITLE_MAX } from './share-api';
import { type HeadingRef, NOUN, useLimits } from './share-steps';
import { isEmpty, mediaProblems } from './step-checks';
import { StepHeading, TitleCount } from './step-layout';
import { SaveState, StepActions, useSaveAndExit } from './save-and-exit';
import { type PictureGate, useEarlierPicture } from './story-picture';
import { useLeaveGuard } from './recorder/leave-guard';
import { type FileState, UploadPanel } from './upload-panel';
import type { Draft } from './use-draft';

type MediaFormat = 'video' | 'audio';
type Prepare = () => Promise<string | { draftId: string; version: number }>;

/**
 * A video or audio story's title and file (M2 plan PR 7). The draft is created once it has a
 * title, before the upload (metadata first: a failed upload leaves the draft to come back to).
 */
export function MediaStep({
  heading,
  draft,
  calls,
  owner,
  file,
  setFile,
  picture,
  checks,
  refreshLimits,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  draft: Draft;
  calls: ShareApi;
  owner: string;
  file: FileState;
  setFile: (state: FileState) => void;
  picture: PictureGate;
  /** Changes when the steps at the top stopped here: show what's missing. */
  checks: number;
  refreshLimits: () => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const limits = useLimits();
  const format = draft.format === 'audio' ? 'audio' : 'video';
  const noun = NOUN[format];
  const [titleProblem, setTitleProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { draftId } = draft;
  /** The step's Continue checks, shown; true if nothing is missing. */
  const check = () => {
    const p = mediaProblems(draft.fields.title, format, file);
    setTitleProblem(p.title ?? null);
    if (!p.title) setProblem(p.problem ?? null);
    return isEmpty(p) && !picture.blocked();
  };
  useEffect(() => {
    if (checks > 0) check();
    // Only when the steps at the top ask (`checks` changes), with the values of that moment.
  }, [checks]);
  // Whether the story has a file (and a picture) from before (another tab or device); read again
  // once this tab's upload is done (Part 1a: whether it replaced a file that couldn't be used).
  const story = useEarlierPicture(
    calls,
    draftId,
    draft.current,
    file === 'uploaded',
    draft.reloads,
  );
  const earlier = (story?.media.length ?? 0) > 0;
  const thumbnail = useThumbnailVideo(story);

  const prepare = async () => {
    if (!draft.fields.title.trim()) {
      setTitleProblem('Give your story a title.');
      return 'Give your story a title first, then choose your file.';
    }
    setTitleProblem(null);
    if (!(await draft.flush())) {
      return 'Your story couldn’t be saved yet, so the upload can’t start. Please try again.';
    }
    const { draftId: id, version } = draft.current();
    if (!id || !version) return 'Your story isn’t saved yet. Please try again.';
    return { draftId: id, version };
  };

  const guard = useLeaveGuard();
  // BR19: from "Record now" until the recording has uploaded, Continue waits, so it never leaves
  // a recording behind.
  const [recordingBusy, setRecordingBusy] = useState(false);
  const saveAndExit = useSaveAndExit(draft, picture);
  // BR6: a recording only on this device is asked about before leaving.
  const exit = {
    ...saveAndExit,
    saveAndExit: async () => guard.ask(() => void saveAndExit.saveAndExit()),
  };
  const video = format === 'video';
  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (recordingBusy || !check()) return;
        if (await picture.ready(draft.flush)) onNext();
      }}
    >
      <StepHeading heading={heading}>Upload your {noun}</StepHeading>
      <div className="flex flex-col gap-5">
        <Field id="story-title" hint error={titleProblem}>
          <div>
            <FieldLabel>Title</FieldLabel>
            <Input
              size="standard"
              maxLength={TITLE_MAX}
              value={draft.fields.title}
              onChange={(e) => draft.update({ title: e.target.value })}
            />
            <TitleCount title={draft.fields.title} />
            <FieldError className="mt-1" />
          </div>
        </Field>
        <div>
          <Text weight="bold" className="mb-1.5">
            Your {noun}
          </Text>
          <FileNotice story={story} format={format} file={file} />
          <UploadPanel
            calls={calls}
            owner={owner}
            format={format}
            limits={limits.uploads}
            draftId={draftId}
            hasEarlierFile={earlier}
            prepare={prepare}
            setVersion={draft.setVersion}
            changedElsewhere={draft.changedElsewhere}
            whenStale={draft.whenStale}
            onState={setFile}
            onCounted={refreshLimits}
            onVideo={video ? thumbnail.onVideo : undefined}
            onReplaced={video ? thumbnail.onReplaced : undefined}
            onRecordingBusy={setRecordingBusy}
          />
        </div>
        {/* An audio story's picture, or (Joel, 2026-10-30) a video's own thumbnail once the
            video is chosen; without one, Bunny's thumbnail (or the site's audio picture). */}
        {(format === 'audio' || file !== 'none') && (
          <MediaPicture
            format={format}
            draft={draft}
            calls={calls}
            owner={owner}
            story={story}
            prepare={prepare}
            picture={picture}
            video={video ? thumbnail.video : undefined}
          />
        )}
      </div>
      <SaveState draft={draft} exit={exit} />
      {(problem ?? picture.problem) && (
        <Text role="alert" tone="danger" className="mt-2">
          {problem ?? picture.problem}
        </Text>
      )}
      <StepActions
        draft={draft}
        exit={exit}
        onBack={onBack}
        continueOff={recordingBusy}
      />
      <Text size="small" tone="quiet" className="mt-4">
        Your {noun} goes straight to our video host in Frankfurt. Only our team
        sees it until your story is approved.
      </Text>
    </form>
  );
}

/**
 * The video a thumbnail is cut to (thumbnail crop, Joel 2026-11-21): this tab's file as the
 * browser read it, else (a draft carried on elsewhere) the shape our video host reports. A file
 * chosen here whose shape can't be read waits for our video host too.
 */
function useThumbnailVideo(story: MyStory | null) {
  const [chosen, setChosen] = useState<{
    file: File;
    facts: MediaFacts;
  } | null>(null);
  const [replaced, setReplaced] = useState(0);
  const onVideo = useCallback(
    (f: File, facts: MediaFacts) => setChosen({ file: f, facts }),
    [],
  );
  const onReplaced = useCallback(() => setReplaced((n) => n + 1), []);
  const hosted = story?.media[0];
  const video: ThumbnailVideo = {
    shape: chosen
      ? chosen.facts.width && chosen.facts.height
        ? { width: chosen.facts.width, height: chosen.facts.height }
        : null
      : hosted?.width && hosted.height
        ? { width: hosted.width, height: hosted.height }
        : null,
    inTab: !!chosen,
    playable: chosen?.facts.playable ? chosen.file : null,
    replaced,
  };
  return { video, onVideo, onReplaced };
}

/**
 * Part 1a: the file sent before couldn't be used. Joel, 2026-11-14: for an audio story's picture
 * video, the recording is asked for again (and a picture if they like). Codex r4 F2: "your new
 * file is in" only once api-user says the failed file was replaced (a new upload since the
 * failure: `mediaProblem` null again while the story is still sent back for its file) and this
 * tab's upload is done, never for an upload this tab kept from before the failure.
 */
function FileNotice({
  story,
  format,
  file,
}: {
  story: MyStory | null;
  format: MediaFormat;
  file: FileState;
}) {
  if (story?.mediaProblem === 'unusable') {
    return (
      <Notice
        kind="info"
        as="p"
        data-media-problem={
          story.unusableFile === 'picture' ? 'picture' : 'unusable'
        }
        className="mb-3"
      >
        {story.unusableFile === 'picture'
          ? 'We couldn’t use your picture. Please upload your recording again, and a picture if you like.'
          : `We couldn’t use your ${format === 'audio' ? 'recording' : 'video'}. Please upload another file.`}
      </Notice>
    );
  }
  if (!story?.unusableFile || file !== 'uploaded') return null;
  return (
    <Notice
      kind="success"
      as="p"
      role="status"
      data-media-problem="replaced"
      className="mb-3"
    >
      Thanks, your new file is in. Send it when you’re ready.
    </Notice>
  );
}

/** A video's thumbnail or an audio story's picture, both optional. */
function MediaPicture({
  format,
  draft,
  calls,
  owner,
  story,
  prepare,
  picture,
  video,
}: {
  format: MediaFormat;
  draft: Draft;
  calls: ShareApi;
  owner: string;
  story: MyStory | null;
  prepare: Prepare;
  picture: PictureGate;
  video: ThumbnailVideo | undefined;
}) {
  const limits = useLimits();
  return (
    <div>
      <Text weight="bold" className="mb-1.5">
        {format === 'video'
          ? 'Add a thumbnail (optional)'
          : 'Add a picture (optional)'}
      </Text>
      <Text size="small" tone="quiet" className="mb-3">
        {format === 'video'
          ? 'The picture shown before your video plays, cut to your video’s shape. Without one, our video host picks a frame.'
          : 'The picture shown while people listen. Without one, we show our own.'}
      </Text>
      <ImagePanel
        calls={calls}
        owner={owner}
        format={format}
        draftId={draft.draftId}
        earlier={story?.image ?? null}
        prepare={prepare}
        setVersion={draft.setVersion}
        current={draft.current}
        changedElsewhere={draft.changedElsewhere}
        whenStale={draft.whenStale}
        onState={picture.onState}
        maxBytes={limits.uploads.imageMaxBytes}
        video={video}
        reloads={draft.reloads}
        conflicted={draft.conflicted}
        knowPicture={draft.knowPicture}
      />
    </div>
  );
}
