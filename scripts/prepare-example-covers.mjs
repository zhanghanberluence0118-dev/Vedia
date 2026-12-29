// Generate the two small UI previews from the actual example frames. Keep
// these with the app so first launch never opens a project or fetches a clip.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
for (const [film, frame] of [
  ["late-tide", "still3.png"],
  ["last-train", "1.jpg"],
]) {
  execFileSync(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-y",
      "-i",
      "public/samples/" + film + "/media/" + frame,
      "-vf",
      "scale=480:-2:flags=lanczos",
      "-frames:v",
      "1",
      "-c:v",
      "libwebp",
      "-quality",
      "85",
      "-compression_level",
      "6",
      "src/assets/" + film + ".webp",
    ],
    { cwd: root },
  );
}
