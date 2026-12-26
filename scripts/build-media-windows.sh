#!/usr/bin/env bash
# Usage: scripts/build-media-windows.sh /path/to/FFmpeg /path/to/output [target-triple]
# Builds LGPL ffmpeg/ffprobe for the Windows desktop bundle. No GPL or nonfree codecs.
set -euo pipefail
src="$(cd "$1" && pwd)"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
target="${3:-x86_64-pc-windows-msvc}"
case "$target" in
  x86_64-pc-windows-msvc|x86_64-pc-windows-gnu) ;;
  *) echo "Requires a native Windows x64 runner" >&2; exit 1 ;;
esac

# Keep the UCRT64 toolchain ahead of any 32-bit Git/MSYS compilers.
if [[ -d /ucrt64/bin ]]; then
  export PATH="/ucrt64/bin:$PATH"
fi
echo "Using $(command -v gcc) ($(gcc -dumpmachine))"
case "$(gcc -dumpmachine)" in
  x86_64-*) ;;
  *) echo "Windows media tools require an x86_64 compiler" >&2; exit 1 ;;
esac

cd "$src"
./configure --arch=x86_64 --target-os=mingw32 \
  --disable-doc --disable-debug --disable-ffplay --disable-network \
  --disable-autodetect --disable-gpl --disable-nonfree --disable-shared --enable-static \
  --enable-mediafoundation --enable-zlib --enable-w32threads \
  --extra-ldflags="-static-libgcc"
# MinGW emits ffmpeg.exe / ffprobe.exe; the unsuffixed make targets do not exist.
make -j"$(nproc)" ffmpeg.exe ffprobe.exe

for tool in ffmpeg ffprobe; do
  install -m755 "$tool.exe" "$out/$tool-$target.exe"
  "$out/$tool-$target.exe" -hide_banner -version
done

version="$("$out/ffmpeg-$target.exe" -hide_banner -version)"
if grep -q -- '--enable-gpl' <<<"$version"; then
  echo "Windows FFmpeg unexpectedly enabled GPL" >&2
  exit 1
fi
if grep -q -- '--enable-nonfree' <<<"$version"; then
  echo "Windows FFmpeg unexpectedly enabled nonfree" >&2
  exit 1
fi
"$out/ffmpeg-$target.exe" -hide_banner -encoders | grep -q h264_mf
"$out/ffmpeg-$target.exe" -v error -f lavfi -i testsrc2=size=320x180:duration=1 \
  -c:v h264_mf -f null -
