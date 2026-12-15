# ClickCapture for Windows x64

ClickCapture is distributed under the MIT license. See licenses/ClickCapture.txt.

## CVCap preview

The WebAssembly decoder includes lz4_flex 0.11.7, ruzstd 0.8.3 and
twox-hash 2.1.5 (MIT). See licenses/cvcap-wasm.txt.

The loopback WebSocket service uses tungstenite 0.28.0 (MIT).
See licenses/tungstenite.txt.

## Media runtime

This software uses libraries from the FFmpeg project under the GNU Lesser
General Public License, version 2.1 or later (LGPL-2.1-or-later).
See licenses/LGPL-2.1.txt for the complete license.

FFmpeg 8.1.2 is built from unmodified sources. The standalone ffmpeg.exe
loads shared libraries from resources/bin. You may replace the libraries
with compatible versions and reverse engineer for debugging modifications.
See scripts/build-capture-media.sh in the corresponding source distribution
for the build instructions. The release build also produces a source archive
containing that script, these notices and the exact upstream inputs.

The media build uses Cisco OpenH264 2.6.0 (BSD-2-Clause), Intel oneVPL
2.17.0 (MIT), NVIDIA codec headers and AMD AMF headers (MIT). Their notices
are in licenses/openh264.txt, libvpl.txt, libvpl-third-party.txt,
nv-codec-headers.txt and amf-headers.txt. OpenH264 is built from source.
These open-source licenses do not grant blanket codec patent rights.

### Build inputs (SHA-256 and source URL)

```
464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c  https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz
558544ad358283a7ab2930d69a9ceddf913f4a51ee9bf1bfb9e377322af81a69  https://github.com/cisco/openh264/archive/refs/tags/v2.6.0.tar.gz
4de3e2faf1e8307fb282e4a43f443191810f6a6b0a484fffa7995ba1c814c6ec  https://github.com/intel/libvpl/archive/refs/tags/v2.17.0.tar.gz
dbeaec433d93b850714760282f1d0992b1254fc3b5a6cb7d76fc1340a1e47563  https://github.com/FFmpeg/nv-codec-headers/archive/refs/tags/n12.2.72.0.tar.gz
6f4ecb701adbd560a4e087cf31e8b090a785d21e6f80511bab0ee922bd0edec1  https://repo.msys2.org/mingw/mingw64/mingw-w64-x86_64-amf-headers-1.5.2-1-any.pkg.tar.zst
```

## Audio and speech

- Signalsmith Stretch and DSP via ssstretch 0.1.0 (MIT). See
  licenses/signalsmith-stretch.txt and licenses/signalsmith-dsp.txt.
- sherpa-onnx 2.0.4 (Apache-2.0). See licenses/sherpa-onnx.txt.
  https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-lib.tar.bz2
  SHA-256 895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050
- The speech runtime includes ONNX Runtime 1.28.2 (MIT). See
  licenses/onnxruntime.txt and licenses/onnxruntime-third-party.txt.
  Speech models are downloaded separately on demand.

## Optional local portrait segmentation

- ort and ort-sys 2.0.0-rc.12 (MIT), see licenses/ort.txt. These use the
  same ONNX Runtime DLL as speech recognition.
- PP-HumanSeg from OpenCV Zoo, copyright 2021 PaddlePaddle Authors,
  Apache-2.0, see licenses/pphumanseg.txt. The unmodified weights are
  downloaded separately on request.
  https://huggingface.co/opencv/human_segmentation_pphumanseg/tree/e876e63603f6c65c1a22576bfd5fc7c07ecf9eb9
  human_segmentation_pphumanseg_2023mar.onnx
  SHA-256 552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24
