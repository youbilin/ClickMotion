#!/usr/bin/env bash
# Ubuntu 24.04 -> Windows x64. Use a clean output directory on every build.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
notices="$root/apps/capture-studio/src-tauri/THIRD_PARTY_NOTICES.md"
out=$(realpath -m "${1:-$root/.tmp/capture-media}")
mkdir -p "$out"
mkdir "$out/bin" "$out/source"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
mkdir sources
jobs=${JOBS:-$(nproc)}
prefix=$work/prefix
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
unset PKG_CONFIG_PATH

# Ship the same tarballs used to compile the DLLs alongside installer artifacts.
while read -r sha url; do
  file="$work/${url##*/}"
  curl --fail --silent --show-error --location --retry 3 --output "$file" "$url"
  echo "$sha  $file" | sha256sum -c -
  tar -xf "$file" -C sources
  mv "$file" "$out/source/"
done < <(tr -d '\r' < "$notices" | grep -E '^[0-9a-f]{64}  https://')
cp "$notices" "$root/scripts/build-capture-media.sh" "$out/source/"

# Link only the MinGW runtime into the two C++ DLLs.
make -C sources/openh264-2.6.0 -j"$jobs" OS=mingw_nt ARCH=x86_64 PREFIX="$prefix" \
  CC=x86_64-w64-mingw32-gcc CXX=x86_64-w64-mingw32-g++ AR=x86_64-w64-mingw32-ar \
  LDFLAGS="-static-libgcc -static-libstdc++" install-shared
cmake -S sources/libvpl-2.17.0 -B vpl-build -DCMAKE_SYSTEM_NAME=Windows \
  -DCMAKE_SYSTEM_PROCESSOR=x86_64 -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc \
  -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++ -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_SHARED_LINKER_FLAGS="-static-libgcc -static-libstdc++" -DCMAKE_INSTALL_PREFIX="$prefix"
cmake --build vpl-build -j"$jobs" --target install
make -C sources/nv-codec-headers-n12.2.72.0 PREFIX="$prefix" install
cp -R sources/mingw64/include/AMF "$prefix/include/"

cd sources/ffmpeg-8.1.2
./configure --prefix="$prefix" --target-os=mingw32 --arch=x86_64 --cross-prefix=x86_64-w64-mingw32- \
  --pkg-config=pkg-config --extra-cflags="-I$prefix/include" --extra-ldflags=-static-libgcc \
  --enable-shared --disable-static --disable-debug --disable-doc --disable-ffplay \
  --disable-gpl --disable-version3 --disable-nonfree --disable-autodetect --disable-network \
  --disable-everything --enable-small --enable-libopenh264 --enable-libvpl --enable-amf \
  --enable-ffnvcodec --enable-nvenc --enable-d3d11va --enable-dxva2 \
  --enable-protocol=file,pipe --enable-indev=lavfi \
  --enable-encoder=h264_nvenc,h264_amf,h264_qsv,libopenh264,aac,gif,ffv1,rawvideo,pcm_s16le,wrapped_avframe \
  --enable-decoder=h264,hevc,aac,gif,ffv1,rawvideo,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,wrapped_avframe,mjpeg,vp8,vp9 \
  --enable-parser=h264,hevc,aac,mjpeg,vp8,vp9,gif --enable-bsf=aac_adtstoasc,h264_mp4toannexb \
  --enable-muxer=mp4,mov,matroska,gif,rawvideo,pcm_s16le,null,framemd5 \
  --enable-demuxer=mov,matroska,gif,rawvideo,wav,pcm_f32le \
  --enable-filter=color,crop,scale,fps,format,split,palettegen,paletteuse,aresample,aformat,atrim,asetpts,atempo,apad,afade,concat,volume,amix,anull,null,trim,setpts,asplit,sine
make -j"$jobs" install
x86_64-w64-mingw32-strip "$prefix"/bin/lib*.dll
cp "$prefix"/bin/*.{dll,exe} "$out/bin/"
cd "$out/bin"
sha256sum *.dll *.exe > SHA256SUMS
du -sh .
cd "$out/source"
sha256sum *.tar.* > SHA256SUMS
