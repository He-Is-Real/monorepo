#!/bin/sh
# The recogniser's model files, fetched at image build (never at run time) into /models, each
# checked against its sha256: Parakeet TDT 0.6B v3 int8, exported to ONNX by onnx-asr's author
# (Creative Commons Attribution 4.0, NVIDIA's model: attribution in the image's labels and
# docs/runbooks/media.md), and the Silero voice detector (MIT), at the Hugging Face revisions the
# owner's Pi test used. The worker image runs it (../image/Containerfile, CWA-31). Needs python3 and sha256sum.
set -eu
# The revision the author tags for the onnx-asr release in requirements.txt (tag onnx-asr-v0.13),
# not one between releases, which can go. Move both together.
parakeet=https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/96a516af41686ac16739edcdf3f3292d8cab5789
silero=https://huggingface.co/istupakov/silero-vad-onnx/resolve/97001b57f56c1d04527594beeeafa6f5f21466dc

mkdir -p /models/parakeet /models/silero
fetch() {
  python3 -c "import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])" "$1" "$2"
  echo "$3  $2" | sha256sum -c
}
fetch "$parakeet/config.json" /models/parakeet/config.json \
  666903c76b9798caf2c210afd4f6cd60b08a8dbf9800ec8d7a3bc0d2148ac466
fetch "$parakeet/vocab.txt" /models/parakeet/vocab.txt \
  d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d
fetch "$parakeet/encoder-model.int8.onnx" /models/parakeet/encoder-model.int8.onnx \
  6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09
fetch "$parakeet/decoder_joint-model.int8.onnx" /models/parakeet/decoder_joint-model.int8.onnx \
  eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70
fetch "$silero/config.json" /models/silero/config.json \
  1094039d370c82889582ba739a3d1caac5754c8b3a17a66a534200c9f72086e2
fetch "$silero/silero_vad.onnx" /models/silero/silero_vad.onnx \
  f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31
chmod -R a+rX /models
