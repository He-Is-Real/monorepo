"""The media worker's speech recogniser (PTR1: Parakeet TDT 0.6B v3, ONNX int8; TC9).

    recognise.py <sound file>

Reads one video or audio file (anything ffmpeg reads), finds its speech with the Silero voice
detector, recognises it with Parakeet TDT 0.6B v3 (int8) through onnx-asr, and prints one JSON
object on stdout, the shape apps/media-worker/src/recogniser.ts `Recognition` takes:

    {"language": "en" | null, "segments": [{"start": 0.0, "end": 1.9, "text": "..."}]}

Times are seconds from the start of the file. Segments are caption-sized: a new one starts after a
sentence's end, after 0.8 s of silence, past 84 characters or past 7 seconds, as in the
transcription test the owner ran on the Pi (project/experiments/transcription-test/run.py). Every
recognised word is kept. The language is guessed from the words (py3langid, among the 25
languages Parakeet v3 knows), since Parakeet does not report one; null when there are no words.

Runs offline: the models are in the worker image (../image/Containerfile), and the worker starts it with no
network. Nothing but the JSON goes to stdout; a short reason goes to stderr and the exit status
is 1 when it fails, 2 when it was called wrongly.
"""

import json
import os
import re
import subprocess
import sys
import tempfile

MODEL_DIR = os.environ.get("PARAKEET_DIR", "/models/parakeet")
VAD_DIR = os.environ.get("SILERO_DIR", "/models/silero")

# Parakeet TDT 0.6B v3's languages (its model card).
LANGUAGES = [
    "bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it",
    "lt", "lv", "mt", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk",
]

# Caption-sized segments (the Pi test's settings).
MAX_CHARS = 84
MAX_SECONDS = 7.0
GAP_SECONDS = 0.8
SENTENCE_END = re.compile(r"[.?!]$")


def tokens_to_words(tokens, starts, offset, end):
    """SentencePiece tokens with start times (seconds into the segment) -> [start, end, word].

    A token starting with a space (`▁`) starts a word. So does any token after a token that is
    only a space (the vocabulary has a standalone `▁`) or that ends with one: the space is a
    word boundary even though it carries no letters. Every segment starts a new word.
    """
    words = []
    boundary = True
    for token, start in zip(tokens, starts):
        piece = token.replace("\u2581", " ")
        text = piece.strip()
        if not text:
            # A separator alone: the next letters start a new word. An empty token changes nothing.
            boundary = boundary or bool(piece)
            continue
        if boundary or piece[0].isspace():
            words.append([start + offset, start + offset, text])
        else:
            words[-1][2] += text
        words[-1][1] = start + offset
        boundary = piece[-1].isspace()
    # A word ends where the next one starts, at most 0.6 s after its last token.
    for i, word in enumerate(words):
        following = words[i + 1][0] if i + 1 < len(words) else end
        word[1] = max(word[0], min(following, word[1] + 0.6))
    return words


def words_to_segments(words):
    """Groups words into caption-sized segments of {start, end, text}."""
    segments, current = [], []

    def close():
        segments.append(
            {
                "start": round(current[0][0], 3),
                "end": round(max(current[-1][1], current[0][0]), 3),
                "text": " ".join(w[2] for w in current),
            }
        )

    for word in words:
        if current:
            text = " ".join(w[2] for w in current)
            if (
                len(text) + 1 + len(word[2]) > MAX_CHARS
                or word[1] - current[0][0] > MAX_SECONDS
                or word[0] - current[-1][1] > GAP_SECONDS
                or SENTENCE_END.search(current[-1][2])
            ):
                close()
                current = []
        current.append(word)
    if current:
        close()
    return segments


def guess_language(text):
    """The words' language among Parakeet's, or None with no words."""
    if not text.strip():
        return None
    from py3langid.langid import MODEL_FILE, LanguageIdentifier

    identifier = LanguageIdentifier.from_model_file(MODEL_FILE)
    identifier.set_languages(LANGUAGES)
    return identifier.classify(text)[0]


def recognise(sound):
    import onnx_asr

    providers = ["CPUExecutionProvider"]
    vad = onnx_asr.load_vad("silero", VAD_DIR, providers=providers)
    model = (
        onnx_asr.load_model(
            "nemo-parakeet-tdt-0.6b-v3", MODEL_DIR, quantization="int8", providers=providers
        )
        .with_vad(vad)
        .with_timestamps()
    )
    with tempfile.TemporaryDirectory() as work:
        wav = os.path.join(work, "sound.wav")
        # 16 kHz mono, as the model takes it; the picture, if any, is dropped.
        subprocess.run(
            ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", sound,
             "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav],
            check=True,
        )
        words = []
        for segment in model.recognize(wav):
            words += tokens_to_words(
                segment.tokens or [], segment.timestamps or [], segment.start, segment.end
            )
    segments = words_to_segments(words)
    return {
        "language": guess_language(" ".join(s["text"] for s in segments)),
        "segments": segments,
    }


def main(argv):
    if len(argv) != 2 or not os.path.isfile(argv[1]):
        print("usage: recognise.py <sound file>", file=sys.stderr)
        return 2
    try:
        result = recognise(argv[1])
    except subprocess.CalledProcessError:
        print("recognise: ffmpeg could not read the sound", file=sys.stderr)
        return 1
    except Exception as err:  # noqa: BLE001 - one short line, never the file's contents
        print(f"recognise: {type(err).__name__}", file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
