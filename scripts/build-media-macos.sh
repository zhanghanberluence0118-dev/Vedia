#!/usr/bin/env bash
# Usage: scripts/build-media-macos.sh /path/to/FFmpeg /path/to/output
set -euo pipefail
src="$(cd "$1" && pwd)"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
target="$(rustc -vV | awk '/^host:/ {print $2}')"
case "$target" in
  aarch64-apple-darwin|x86_64-apple-darwin) ;;
  *) echo "Requires a native macOS runner" >&2; exit 1 ;;
esac
export MACOSX_DEPLOYMENT_TARGET=12.0
cd "$src"
./configure --disable-doc --disable-debug --disable-ffplay --disable-network \
  --disable-autodetect --disable-gpl --disable-nonfree --disable-shared --enable-static \
  --enable-videotoolbox --enable-audiotoolbox --enable-zlib --disable-x86asm
make -j"$(sysctl -n hw.logicalcpu)" ffmpeg ffprobe
for tool in ffmpeg ffprobe; do
  install -m755 "$tool" "$out/$tool-$target"
  "$out/$tool-$target" -version
done
./ffmpeg -v error -f lavfi -i testsrc2=size=320x180:duration=1 \
  -c:v h264_videotoolbox -allow_sw 1 -f null -
