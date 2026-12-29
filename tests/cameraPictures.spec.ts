import { expect, test, type TestInfo } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { blankProject } from "../src/store/useWorkbenchStore";
import { codeAt, marker, reference } from "./stillFixtures";

function delayedCamera(
  info: TestInfo,
  name: string,
  pictureStart: number,
  soundStart: number,
  soundLength = 2,
) {
  const input = info.outputPath("numbered.mp4");
  marker(input);
  const path = info.outputPath(name);
  const webm = name.endsWith(".webm");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-nostdin",
    "-threads",
    "1",
    "-itsoffset",
    String(pictureStart),
    "-i",
    input,
    "-itsoffset",
    String(soundStart),
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=640:sample_rate=48000:duration=" + soundLength,
    "-c:v",
    webm ? "libvpx" : "copy",
    "-fps_mode",
    "passthrough",
    "-threads",
    "1",
    "-g",
    "15",
    "-c:a",
    webm ? "libopus" : name.endsWith(".mov") ? "pcm_s16le" : "aac",
    "-y",
    path,
  ]);
  const seconds = Number(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      path,
    ]),
  );
  return { seconds, path, name, data: readFileSync(path).toString("base64") };
}

test("同期声、迟到的画面与短音轨不会打断选段。逐帧对照导出的编号和片尾", async ({ page }, info) => {
  test.setTimeout(80_000);
  await page.goto("/");
  for (const [name, delay, voice, length] of [
    ["picture.mp4", 0.333, 0, 2],
    ["short.mp4", 0, 0, 1.24],
    ["late.mov", 0, 0.333, 2],
    ["picture.webm", 0.333, 0, 2],
    ["late.webm", 0, 0.333, 2],
  ] as const) {
    const { data, seconds, path } = delayedCamera(info, name, delay, voice, length);
    const project = blankProject();
    const duration = Math.round(seconds * 1e6);
    Object.assign(project.settings, { width: 160, height: 90, fps: "25/1", aspect: "16:9" });
    project.assets = [
      {
        id: name,
        kind: "video",
        source_path: name,
        file_name: name,
        width: 160,
        height: 90,
        thumbnail_path: null,
        duration_us: duration,
        has_audio: true,
      },
    ];
    const scene = project.episodes[0].scenes[0];
    scene.shots = [
      {
        ...scene.shots[0],
        active_picture_id: name,
        picture_takes: [
          {
            id: name,
            asset_id: name,
            trim_in_us: 0,
            trim_out_us: duration,
            volume: 1,
            label: "v1",
            rating: "normal",
            note: "",
            created_at: project.created_at,
          },
        ],
      },
    ];
    const from = delay ? 0 : 5;
    const result = await page.evaluate(
      async ({ data, name, project, duration, from }) => {
        const { renderBrowser } = await import("/src/lib/browserRender.ts");
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const file = new File([bytes], name);
        const { blob } = await renderBrowser(project, () => file, {
          range: { startUs: from * 40_000, endUs: duration },
        });
        const original = new Uint8Array(await file.arrayBuffer());
        return {
          unchanged: original.every((v, i) => v === bytes[i]),
          movie: Array.from(new Uint8Array(await blob.arrayBuffer())),
          decoders: document.querySelectorAll("[data-frame-decoder]").length,
        };
      },
      { data, name, project, duration, from },
    );
    expect(result.unchanged, name).toBe(true);
    expect(result.decoders, name).toBe(0);
    const movie = Buffer.from(result.movie);
    const rgb = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-threads",
        "1",
        "-i",
        "pipe:0",
        "-map",
        "0:V:0",
        "-fps_mode",
        "passthrough",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-threads",
        "1",
        "pipe:1",
      ],
      { input: movie, maxBuffer: 6 * 1024 * 1024 },
    );
    const codes = Array.from({ length: rgb.length / (160 * 90 * 3) }, (_, i) =>
      codeAt((j) => rgb[(i * 160 * 90 + 40 * 160 + j * 16 + 8) * 3]),
    );
    expect(codes, name).toEqual(reference(path, seconds).slice(from));
    const audio = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-threads",
        "1",
        "-i",
        "pipe:0",
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        "48000",
        "-f",
        "s16le",
        "pipe:1",
      ],
      { input: movie },
    );
    const samples = new Int16Array(audio.buffer, audio.byteOffset, audio.length / 2);
    // Decoder padding is bounded and no part of a delayed camera track
    // should be audible ahead of its first packet after the marked in.
    expect(
      samples.some((v) => Math.abs(v) > 1000),
      name,
    ).toBe(true);
    if (voice > 0)
      expect(
        samples.slice(0, 4000).every((v) => Math.abs(v) < 64),
        name,
      ).toBe(true);
    if (length < 2)
      expect(
        samples.slice(-5000).every((v) => Math.abs(v) < 64),
        name,
      ).toBe(true);
  }
});
