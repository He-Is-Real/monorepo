'use client';

import { useState } from 'react';
import { Heading, Icon, Notice, Text } from '@heisreal/web-ui';
import { ACCEPT, type UploadFormat } from '../media-file';
import { primary, secondary } from '../step-layout';
import type { CameraProblem } from './capture';
import { opensCameraApp } from './camera-app';
import { useTitleFirst } from '../title-first';

/**
 * The recorder's screens around the camera: before asking for it (mockup 2), inside Instagram,
 * Facebook or WhatsApp (BR9, mockup 8), and the camera-blocked screen (BR13, mockup 7). Every
 * one of them has a way to a file: "Choose a file", and where the recorder can't run, on a phone
 * or tablet, "Use your camera app instead" (a file input that opens the phone's camera app). A
 * computer, touch screen or not, gets no camera app button: its browser ignores `capture` and
 * opens the file chooser, and a page can't open a computer's camera app (camera-app.ts,
 * REQ-SHR-155). What either gives goes through the
 * same checks and upload as a chosen file.
 */

const DEVICE: Record<UploadFormat, string> = {
  video: 'camera and microphone',
  audio: 'microphone',
};

/** A button that opens the file chooser, or with `capture` the phone's camera or voice recorder. */
export function FileButton({
  format,
  capture,
  main,
  onFile,
  children,
}: {
  format: UploadFormat;
  /** Opens the phone's camera app (or voice recorder) rather than its files. */
  capture?: boolean;
  main?: boolean;
  onFile: (file: File | undefined) => void;
  children: React.ReactNode;
}) {
  const { waits, why } = useTitleFirst();
  return (
    <label
      className={`${main ? primary : secondary} cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring ${waits ? 'pointer-events-none opacity-60' : ''}`}
    >
      {children}
      <input
        type="file"
        // The camera app hands back what it records (a phone's own type), so any video or sound.
        accept={capture ? `${format}/*` : ACCEPT[format]}
        {...(capture ? { capture: format === 'video' ? 'user' : true } : {})}
        className="sr-only"
        disabled={waits}
        aria-describedby={why}
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          e.target.value = '';
          onFile(chosen);
        }}
      />
    </label>
  );
}

/**
 * "Use your camera app instead" (a phone or tablet only) and "Choose a file": the ways in when
 * the recorder can't run (BR13, REQ-SHR-155).
 */
export function OtherWays({
  format,
  onFile,
}: {
  format: UploadFormat;
  onFile: (file: File | undefined) => void;
}) {
  return (
    <>
      {opensCameraApp() && (
        <FileButton format={format} capture onFile={onFile}>
          <Icon name={format === 'video' ? 'camera' : 'microphone'} />
          {format === 'video'
            ? 'Use your camera app instead'
            : 'Use your voice recorder app instead'}
        </FileButton>
      )}
      <FileButton format={format} onFile={onFile}>
        <Icon name="upload" />
        Choose a file
      </FileButton>
    </>
  );
}

function Buttons({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
      {children}
    </div>
  );
}

/** Before asking for the camera (mockup 2): what the browser will ask, and a few tips. */
export function Intro({
  format,
  cameraOff,
  onTurnOn,
  onBack,
}: {
  format: UploadFormat;
  /** The camera was on and went (BR15): it's asked for again. */
  cameraOff?: boolean;
  onTurnOn: () => void;
  onBack: () => void;
}) {
  const video = format === 'video';
  return (
    <section aria-labelledby="recorder-intro" data-recorder="intro">
      <Heading id="recorder-intro" level={3} size="sub" className="mb-2">
        Record your story
      </Heading>
      {cameraOff && (
        <Notice kind="info" as="p" role="status" className="mb-3">
          Your {video ? 'camera' : 'microphone'} turned off. Turn it on again to
          record.
        </Notice>
      )}
      <Text>
        Your browser will ask to use the {DEVICE[format]}. Choose Allow.
      </Text>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>
          <Text as="span">
            Find a quiet place{video && ' with light in front of you'}.
          </Text>
        </li>
        {video && (
          <li>
            <Text as="span">
              On a phone, hold it upright or lean it on something.
            </Text>
          </li>
        )}
        <li>
          <Text as="span">
            Keep this page open: switching app or locking the phone pauses the
            recording.
          </Text>
        </li>
        <li>
          <Text as="span">
            Nothing is sent until you choose Use and upload this file.
          </Text>
        </li>
      </ul>
      <Buttons>
        <button type="button" className={primary} onClick={onTurnOn}>
          <Icon name={video ? 'camera' : 'microphone'} />
          Turn on {video ? 'camera' : 'microphone'}
        </button>
        <button type="button" className={secondary} onClick={onBack}>
          Back
        </button>
      </Buttons>
    </section>
  );
}

/**
 * Inside Instagram, Facebook or WhatsApp (BR9, mockup 8): open the page in a browser to record,
 * or the other ways in (BR13: the camera app works there, as it does wherever the recorder can't).
 */
export function InAppBrowser({
  format,
  onFile,
  onBack,
}: {
  format: UploadFormat;
  onFile: (file: File | undefined) => void;
  onBack: () => void;
}) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const link = typeof window === 'undefined' ? '' : window.location.href;
  return (
    <section aria-labelledby="recorder-in-app" data-recorder="in-app">
      <Heading id="recorder-in-app" level={3} size="sub" className="mb-2">
        Open this page in Safari or Chrome to record
      </Heading>
      <Text>
        Recording doesn’t work inside the Instagram, Facebook or WhatsApp
        browser. Copy the link, then open Safari or Chrome and paste it. Once
        your story has a title it’s saved, so you can carry on there.
      </Text>
      <Buttons>
        <button
          type="button"
          className={primary}
          onClick={() => {
            // Some in-app browsers have no clipboard: the link is then shown to copy by hand.
            if (!navigator.clipboard) return setCopied('no');
            navigator.clipboard.writeText(link).then(
              () => setCopied('yes'),
              () => setCopied('no'),
            );
          }}
        >
          Copy the link
        </button>
        <OtherWays format={format} onFile={onFile} />
        <button type="button" className={secondary} onClick={onBack}>
          Back
        </button>
      </Buttons>
      <div role="status" className="mt-3">
        {copied === 'yes' && <Text size="small">Link copied.</Text>}
        {copied === 'no' && (
          <Text size="small" className="[overflow-wrap:anywhere]">
            Copy this link: {link}
          </Text>
        )}
      </div>
    </section>
  );
}

/** Why the recorder can't go on, in the camera-blocked screen's words (mockup 7). */
function why(
  problem: CameraProblem | 'failed' | 'memory',
  format: UploadFormat,
  siteBlocked: boolean,
): string {
  const device = DEVICE[format];
  switch (problem) {
    case 'denied':
      return siteBlocked
        ? `We can’t use your ${device}. Your browser is set to block them for this site, so it won’t ask again until you allow them.`
        : `We can’t use your ${device}. The browser’s question was closed, or this device’s settings keep the browser from using them.`;
    // A missing device gets no question from the browser: the words say so, so nobody waits for
    // one (REQ-SHR-166).
    case 'missing':
      return format === 'video'
        ? 'We couldn’t find a camera and microphone on this device, so your browser didn’t ask to use them. Plug them in, or turn them on in this device’s settings, then choose Try again.'
        : 'We couldn’t find a microphone, so your browser didn’t ask to use it. Plug one in, or turn it on in this device’s settings, then choose Try again.';
    case 'no-camera':
      return 'We couldn’t find a camera, so your browser didn’t ask to use it. Plug one in, or turn it on in this device’s settings, then choose Try again.';
    case 'not-found':
      return 'We couldn’t find the camera or microphone this needs, so your browser didn’t ask to use them. Check both are plugged in or turned on in this device’s settings, then choose Try again.';
    case 'no-microphone':
      return 'We couldn’t find a microphone, so your browser didn’t ask to use your camera. A video needs both. Plug a microphone in, or turn it on in this device’s settings, then choose Try again.';
    case 'busy':
      return `Your ${device} didn’t start. Another app or tab may be using it: close it, then choose Try again.`;
    case 'unsupported':
      return 'This browser can’t record here.';
    case 'failed':
      return 'The recording stopped before anything could be kept.';
    case 'memory':
      return 'This device ran out of room to keep the recording. Record a shorter one, or use another way below.';
  }
}

/**
 * How to allow the camera and microphone again. When the site's setting blocks them, the browser
 * never asks again by itself: the person allows them or removes the block in the site's settings
 * (the icon at the start of the address, or the camera icon in the address bar). Otherwise Try again asks again; if it still doesn't,
 * the device's own privacy settings keep the browser from the camera.
 */
function AllowSteps({
  format,
  siteBlocked,
}: {
  format: UploadFormat;
  siteBlocked: boolean;
}) {
  // Worded for Chrome, Edge and Firefox alike: Firefox's panel removes a block rather than
  // offering Allow, so the steps say "allow, or remove the block".
  const device = DEVICE[format];
  const icon = `the icon at the start of the address, or the ${format === 'video' ? 'camera' : 'microphone'} icon in the address bar`;
  const steps = siteBlocked
    ? [
        `Open this site’s settings: select ${icon} (on a phone, tap it).`,
        `Allow the ${device}, or remove the block.`,
        'Come back and choose Try again. When your browser asks, choose Allow.',
      ]
    : [
        'Choose Try again. When your browser asks, choose Allow.',
        `If it doesn’t ask, open this site’s settings from ${icon}, then allow the ${device} or remove the block.`,
        `If they’re already allowed, open this device’s privacy settings, allow your browser to use the ${device}, then choose Try again.`,
      ];
  return (
    <ol className="mt-3 list-decimal space-y-1 pl-5">
      {steps.map((step) => (
        <li key={step}>
          <Text as="span">{step}</Text>
        </li>
      ))}
    </ol>
  );
}

/** The camera-blocked screen (BR13, mockup 7): why, how to allow it, and the other ways in. */
export function Blocked({
  format,
  problem,
  siteBlocked = false,
  onTryAgain,
  onFile,
  onBack,
}: {
  format: UploadFormat;
  problem: CameraProblem | 'failed' | 'memory';
  /** For 'denied': the browser's setting for this site blocks it, so it won't ask again. */
  siteBlocked?: boolean;
  onTryAgain: () => void;
  onFile: (file: File | undefined) => void;
  onBack: () => void;
}) {
  return (
    <section
      aria-labelledby="recorder-blocked"
      data-recorder="blocked"
      data-problem={problem}
      data-site-blocked={problem === 'denied' ? String(siteBlocked) : undefined}
    >
      <Heading id="recorder-blocked" level={3} size="sub" className="mb-2">
        {problem === 'unsupported'
          ? 'Recording isn’t available here'
          : 'We can’t record right now'}
      </Heading>
      <Notice kind="warning" as="p" role="alert">
        {why(problem, format, siteBlocked)}
      </Notice>
      {problem === 'denied' && (
        <AllowSteps format={format} siteBlocked={siteBlocked} />
      )}
      <Buttons>
        {problem !== 'unsupported' && (
          <button type="button" className={primary} onClick={onTryAgain}>
            Try again
          </button>
        )}
        <OtherWays format={format} onFile={onFile} />
        <button type="button" className={secondary} onClick={onBack}>
          Back
        </button>
      </Buttons>
    </section>
  );
}
