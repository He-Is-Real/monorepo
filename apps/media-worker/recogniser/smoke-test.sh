#!/usr/bin/env bash
# The worker image's recogniser on a spoken sentence (REQ-TRN-010, REQ-TRN-013): CI runs it on both
# platforms (.github/workflows/worker-os.yml), and anyone can run it on a local build.
#
#   apps/media-worker/recogniser/smoke-test.sh <image>    # e.g. localhost/media-worker:test
#
# recognise.py runs inside the worker image (../image/, CWA-31) as the worker runs it there
# (src/parakeet.ts): in a network namespace of its own made by unshare, python3 -I, a read-only
# root.
#
# The sentence is spoken by espeak-ng, in a throwaway container of the image's own base (nothing is
# committed, nothing of a story is used), and made into an MP4 as Bunny serves a story's copy. The
# check: one JSON line with the language `en`, segments in time order inside the sound's length, and
# the words heard. Needs Podman.
set -euo pipefail
image="${1:?usage: smoke-test.sh <image>}"
base=docker.io/library/python:3.12.16-slim-trixie@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

sentence="Hello. This is a test of the speech recogniser. It runs on the Raspberry Pi."
podman run --rm -v "$work:/out:Z" "$base" sh -c "
  set -e
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends espeak-ng ffmpeg >/dev/null 2>&1
  espeak-ng -v en-gb -s 140 -w /tmp/speech.wav '$sentence'
  ffmpeg -nostdin -loglevel error -f lavfi -i color=c=black:s=240x426 -i /tmp/speech.wav \
    -shortest -c:v libx264 -c:a aac -pix_fmt yuv420p /out/sound.mp4
"
# The image's own user is not this one, so the file is open to all.
chmod a+rX "$work" "$work/sound.mp4"

podman run --rm --log-driver=none --pull=never --network=none --read-only --tmpfs /tmp \
  --cap-drop=all --security-opt=no-new-privileges --entrypoint unshare \
  -v "$work:/in:ro,Z" "$image" \
  --user --net -- python3 -I /opt/recogniser/recognise.py /in/sound.mp4 >"$work/out.json"

python3 - "$work/out.json" <<'EOF'
import json, sys
lines = open(sys.argv[1]).read().splitlines()
assert len(lines) == 1, f"expected one line, got {len(lines)}"
result = json.loads(lines[0])
print(json.dumps(result, ensure_ascii=False))
assert set(result) == {"language", "segments"}, result.keys()
assert result["language"] == "en", result["language"]
segments = result["segments"]
assert segments, "no segments"
last = 0.0
for s in segments:
    assert set(s) == {"start", "end", "text"}, s
    assert 0 <= s["start"] <= s["end"] <= 30, s
    assert s["start"] >= last, "segments out of order"
    assert s["text"].strip(), s
    last = s["start"]
words = " ".join(s["text"] for s in segments).lower()
for word in ("hello", "test", "raspberry"):
    assert word in words, f"{word!r} not heard in {words!r}"
print("smoke-test: ok")
EOF
