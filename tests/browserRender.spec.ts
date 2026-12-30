import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { blankProject } from "../src/store/useWorkbenchStore";
import type { BrowserRenderMaxEdge, BrowserRenderRange } from "../src/lib/browserRender";
import type { Asset, Project, Take } from "../src/types/vedia";

type Renderer = typeof import("../src/lib/browserRender");
type Host = Window & {
  renderer: Renderer;
  files: Map<string, Blob>;
  probeBrowserAsset: typeof import("../src/lib/browserMediaProbe").probeBrowserAsset;
  localFilmstrip: typeof import("../src/components/localFilmstrip").localFilmstrip;
};

function example() {
  const project = blankProject();
  Object.assign(project.settings, { width: 320, height: 180, fps: "25/1", aspect: "16:9" });
  const asset = (
    file_name: string,
    kind: Asset["kind"],
    duration_us: number,
    width: number | null = null,
    height: number | null = null,
  ): Asset => ({
    id: file_name,
    source_path: file_name,
    file_name,
    kind,
    duration_us,
    has_audio: kind !== "image",
    width,
    height,
    thumbnail_path: null,
  });
  project.assets = [
    asset("bars.mp4", "video", 1_200_000, 160, 90),
    asset("voice.wav", "audio", 1_200_000),
    asset("cue.wav", "audio", 2_500_000),
    asset("still.png", "image", 3_000_000, 90, 160),
  ];
  const take = (asset_id: string, trim_in_us: number, trim_out_us: number, volume = 1): Take => ({
    id: asset_id,
    asset_id,
    trim_in_us,
    trim_out_us,
    volume,
    label: "v1",
    rating: "normal",
    note: "",
    created_at: project.created_at,
  });
  const ep = project.episodes[0];
  const [base] = ep.scenes[0].shots;
  base.fallback_duration_us = 600_000;
  ep.scenes[0].shots = [
    {
      ...base,
      active_picture_id: "bars.mp4",
      picture_takes: [take("bars.mp4", 200_000, 1_000_000)],
      active_voice_id: "voice.wav",
      voice_takes: [take("voice.wav", 100_000, 550_000, 0.5)],
    },
    { ...base, id: "empty", number: 2 },
    {
      ...base,
      id: "still",
      number: 3,
      active_picture_id: "still.png",
      picture_takes: [take("still.png", 0, 600_000)],
    },
  ];
  ep.bgm_clips = [
    {
      id: "cue",
      asset_id: "cue.wav",
      label: "配乐",
      timeline_start_us: 100_000,
      trim_in_us: 300_000,
      trim_out_us: 2_400_000,
      fade_in_us: 300_000,
      fade_out_us: 500_000,
      muted: false,
      volume: 0.5,
    },
  ];
  return project;
}

// Temporary test signals: three color steps with an embedded 500 Hz tone,
// independent 1500/700 Hz signals, and a portrait still. No network fixtures.
function sources(info: TestInfo) {
  const paths = ["bars.mp4", "voice.wav", "cue.wav", "still.png"].map((name) => info.outputPath(name));
  const lavfi = (desc: string) => ["-f", "lavfi", "-i", desc];
  const write = (file: string, ...args: string[]) =>
    execFileSync("ffmpeg", ["-v", "error", "-y", ...args, "-threads", "1", file]);
  write(
    paths[0],
    ...["red", "lime", "blue"].flatMap((c) => lavfi("color=c=" + c + ":s=160x90:r=25:d=0.4")),
    ...lavfi("sine=f=500:r=48000:d=1.2"),
    "-filter_complex",
    "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
    "-map",
    "[v]",
    "-map",
    "3:a",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-g",
    "5",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-movflags",
    "+faststart",
  );
  write(paths[1], ...lavfi("sine=f=1500:r=44100:d=1.2"));
  write(paths[2], ...lavfi("sine=f=700:r=48000:d=2.5"));
  write(paths[3], ...lavfi("color=cyan:s=90x160"), "-frames:v", "1");
  return paths;
}

async function offline(page: Page, paths: string[] = []) {
  await page.route("**/review-test", (r) =>
    r.fulfill({ contentType: "text/html", body: "<input type=file multiple><a>下载</a>" }),
  );
  await page.goto("/review-test");
  if (paths.length) await page.locator("input").setInputFiles(paths);
  await page.evaluate(async () => {
    const renderer = await import("/src/lib/browserRender.ts");
    const { probeBrowserAsset } = await import("/src/lib/browserMediaProbe.ts");
    const { localFilmstrip } = await import("/src/components/localFilmstrip.ts");
    const files = new Map([...document.querySelector("input")!.files!].map((f) => [f.name, f]));
    Object.assign(window, { renderer, files, probeBrowserAsset, localFilmstrip });
  });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  await page.context().setOffline(true);
  return requests;
}

async function save(
  page: Page,
  project: Project,
  path: string,
  range?: BrowserRenderRange,
  format?: "webm" | "mp4",
  maxEdge?: BrowserRenderMaxEdge,
) {
  const result = await page.evaluate(
    async ({ project, range, format, maxEdge }) => {
      const { renderer, files } = window as unknown as Host;
      const progress: number[] = [],
        paths: string[] = [];
      const { blob, extension } = await renderer.renderBrowser(
        project,
        async (path) => {
          paths.push(path);
          return files.get(path);
        },
        { range, format, maxEdge, onProgress: (p) => progress.push(p) },
      );
      const a = document.querySelector("a")!;
      if (a.href) URL.revokeObjectURL(a.href);
      a.href = URL.createObjectURL(blob);
      a.download = "本地审片." + extension;
      return {
        progress,
        paths,
        type: blob.type,
        remaining: document.querySelectorAll("[data-frame-decoder]").length,
      };
    },
    { project, range, format, maxEdge },
  );
  expect(result.type).toBe("video/" + (format ?? "webm"));
  expect(result.progress[0]).toBe(0);
  expect(result.progress.at(-1)).toBe(100);
  expect(result.progress).toEqual([...new Set(result.progress)].sort((a, b) => a - b));
  expect(result.remaining).toBe(0);
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("a").click()]);
  expect(download.suggestedFilename()).toBe("本地审片." + (format ?? "webm"));
  await download.saveAs(path);
  return result.paths;
}

function probe(path: string) {
  const text = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", path],
    { encoding: "utf8" },
  );
  return JSON.parse(text);
}
function decoded(path: string, stream: string, ...args: string[]) {
  return execFileSync(
    "ffmpeg",
    ["-v", "error", "-xerror", "-threads", "1", "-i", path, "-map", stream, ...args, "pipe:1"],
    { maxBuffer: 4 * 1024 * 1024 },
  );
}
function frames(path: string, filters = "") {
  const bytes = decoded(
    path,
    "0:v",
    "-vf",
    filters + "scale=8:8",
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
  );
  const colors: string[] = [];
  for (let i = 0; i < bytes.length; i += 8 * 8 * 3) {
    const pos = i + 3 * (4 * 8 + 4);
    const [r, g, b] = bytes.subarray(pos, pos + 3);
    colors.push(
      Math.max(r, g, b) < 32
        ? "K"
        : g > 125 && b > 125
          ? "C"
          : r > g && r > b
            ? "R"
            : g > b
              ? "G"
              : "B",
    );
  }
  return { colors: colors.join(""), lastBorder: Math.max(...bytes.subarray(-96, -93)) };
}
function audio(path: string) {
  const pcm = decoded(path, "0:a", "-f", "f32le", "-acodec", "pcm_f32le");
  // Amplitude of a single test frequency over a 40 ms window.
  function amplitude(t: number, hz: number, channel = 0) {
    let x = 0,
      y = 0;
    for (let i = 0; i < 1920; i++) {
      const a = pcm.readFloatLE((Math.round(48000 * t) - 960 + i) * 8 + channel * 4);
      const phase = (i * 2 * Math.PI * hz) / 48000;
      x += a * Math.cos(phase);
      y += a * Math.sin(phase);
    }
    return Math.hypot(x, y) / 960;
  }
  return { samples: pcm.length / 8, amplitude };
}

test("离线下载后逐帧解码，裁剪、缺镜、画幅和三种声音的淡变精确对齐", async ({ page }, info) => {
  const requests = await offline(page, sources(info));
  const p = example(),
    path = info.outputPath("all.webm");
  const paths = await save(page, p, path);
  expect(paths.sort()).toEqual(["bars.mp4", "cue.wav", "still.png", "voice.wav"]);
  const { streams, format } = probe(path);
  expect(format.format_name).toContain("webm");
  expect(Number(format.duration)).toBe(2);
  expect(streams).toHaveLength(2);
  expect(streams[0]).toMatchObject({
    codec_name: "vp8",
    width: 320,
    height: 180,
    avg_frame_rate: "25/1",
  });
  expect(streams[1]).toMatchObject({ codec_name: "opus", sample_rate: "48000", channels: 2 });
  const video = frames(path);
  expect(video.colors).toBe(
    "R".repeat(5) + "G".repeat(10) + "B".repeat(5) + "K".repeat(15) + "C".repeat(15),
  );
  expect(video.lastBorder).toBeLessThan(32);
  const sound = audio(path);
  expect(sound.samples).toBe(96_000);
  for (const [at, hz, level] of [
    [0.05, 500, 0.088],
    [0.05, 1500, 0.044],
    [0.05, 700, 0],
    [0.25, 700, 0.022],
    [0.4, 700, 0.044],
    [0.5, 1500, 0],
    [0.85, 500, 0],
    [1.65, 700, 0.031],
    [1.85, 700, 0.013],
  ])
    expect(sound.amplitude(at, hz), at + " s / " + hz + " Hz").toBeCloseTo(level, 2);
  const playback = await page.evaluate(async () => {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    document.body.append(v);
    return await new Promise<number[]>((resolve, reject) => {
      v.onerror = () => reject(v.error?.message);
      v.onloadeddata = () => {
        v.currentTime = 0.48;
      };
      v.onseeked = () => {
        const c = document.createElement("canvas");
        c.width = c.height = 8;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(v, 0, 0, 8, 8);
        resolve([v.duration, ...ctx.getImageData(4, 4, 1, 1).data]);
        v.removeAttribute("src");
        v.load();
        v.remove();
      };
      v.src = document.querySelector("a")!.href;
    });
  });
  expect(playback[0]).toBe(2);
  expect(playback[2]).toBeGreaterThan(180);
  expect(playback[4]).toBe(255);
  expect(requests).toEqual([]);
});

test("分数帧率与非整包音频的标记区间不会重启淡变或多出静音尾包", async ({ page }, info) => {
  const requests = await offline(page, sources(info));
  const p = example(),
    path = info.outputPath("excerpt.webm");
  p.settings.fps = "30000/1001";
  await save(page, p, path, { startUs: 200_200, endUs: 1_750_000 });
  const { streams, format } = probe(path);
  expect(streams[0].avg_frame_rate).toBe("30000/1001");
  expect(+format.duration).toBeCloseTo(1.5498, 5);
  expect(frames(path).colors).toBe("G".repeat(12) + "B".repeat(6) + "K".repeat(18) + "C".repeat(10));
  const sound = audio(path);
  expect(sound.samples).toBe(74_390);
  expect(sound.amplitude(0.05, 700)).toBeCloseTo(0.022, 2);
  expect(sound.amplitude(1.45, 700)).toBeCloseTo(0.031, 2);
  expect(requests).toEqual([]);
});

test("静音和范围外素材不触发解析，确实没有声音时只生成 VP8 视频轨", async ({ page }, info) => {
  const source = sources(info);
  const requests = await offline(page, [source[3]]);
  const p = example(),
    path = info.outputPath("silent.webm");
  p.episodes[0].bgm_clips[0].muted = true;
  expect(await save(page, p, path, { startUs: 800_000, endUs: 2_000_000 })).toEqual(["still.png"]);
  expect(probe(path).streams.map((s: { codec_name: string }) => s.codec_name)).toEqual(["vp8"]);
  expect(frames(path).colors).toBe("K".repeat(15) + "C".repeat(15));
  expect(requests).toEqual([]);
});

test("可变帧率的跨切点保帧与桌面滤镜逐帧相同，解码暂时空白会重试", async ({ page }, info) => {
  const source = info.outputPath("bars.mp4"),
    path = info.outputPath("held.webm");
  const color = (name: string, duration: number) => [
    "-f",
    "lavfi",
    "-i",
    "color=c=" + name + ":s=160x90:r=100:d=" + duration,
  ];
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    ...color("red", 0.35),
    ...color("lime", 0.42),
    ...color("blue", 0.43),
    "-filter_complex",
    "[0:v][1:v][2:v]concat=n=3:v=1:a=0,select='eq(n,0)+eq(n,35)+eq(n,77)+eq(n,119)'[v]",
    "-map",
    "[v]",
    "-fps_mode",
    "vfr",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-threads",
    "1",
    source,
  ]);
  const requests = await offline(page, [source]);
  const p = example();
  p.assets[0].has_audio = false;
  p.episodes[0].bgm_clips[0].muted = true;
  p.episodes[0].scenes[0].shots[0].voice_takes[0].muted = true;
  await page.evaluate(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    const seeks: number[] = [];
    Object.assign(window, { seeks });
    CanvasRenderingContext2D.prototype.drawImage = function (...args: Parameters<typeof draw>) {
      const source = args[0];
      if (source instanceof HTMLVideoElement) {
        seeks.push(Math.round(source.currentTime * 1000));
        if (seeks.length === 2) return; // Simulate one seeked event ahead of the decoder.
      }
      draw.apply(this, args);
    } as typeof draw;
  });
  await save(page, p, path, { startUs: 0, endUs: 800_000 });
  const native = frames(
    source,
    "setpts=PTS-STARTPTS,trim=end=1.0,fps=25:eof_action=pass,tpad=stop_mode=clone:stop=-1,trim=start_frame=5:end_frame=25,setpts=PTS-STARTPTS,",
  );
  expect(native.colors).toBe("R".repeat(4) + "G".repeat(10) + "B".repeat(6));
  expect(frames(path).colors).toBe(native.colors);
  const seeks = await page.evaluate(() => (window as any).seeks as number[]);
  expect([...new Set(seeks)]).toEqual([1, 351, 771]);
  expect(seeks.length).toBeGreaterThan(3);
  expect(requests).toEqual([]);
});

test("十分钟后的立体声区间只读临近 WAV 数据，跨窗转换采样率不断音", async ({ page }, info) => {
  const requests = await offline(page);
  const p = example(),
    path = info.outputPath("long.webm");
  const ep = p.episodes[0],
    blank = ep.scenes[0].shots[1];
  blank.fallback_duration_us = 610_000_000;
  ep.scenes[0].shots = [blank];
  p.assets[2].duration_us = 610_000_000;
  Object.assign(ep.bgm_clips[0], {
    timeline_start_us: 0,
    trim_in_us: 0,
    trim_out_us: 610_000_000,
    volume: 1,
  });
  const size = await page.evaluate(() => {
    const { files } = window as unknown as Host;
    const rate = 44100,
      bytes = rate * 610 * 4;
    const header = new Uint8Array(44),
      view = new DataView(header.buffer);
    const text = new TextEncoder();
    header.set(text.encode("RIFF"));
    view.setUint32(4, bytes + 36, true);
    header.set(text.encode("WAVEfmt "), 8);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 2, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 4, true);
    view.setUint16(32, 4, true);
    view.setUint16(34, 16, true);
    header.set(text.encode("data"), 36);
    view.setUint32(40, bytes, true);
    const silence = new Blob([new Uint8Array(rate * 4)]);
    const tones = new Int16Array(rate * 2);
    for (let i = 0; i < rate; i++) {
      tones[2 * i] = Math.round(3276.8 * Math.sin((2 * Math.PI * 700 * i) / rate));
      tones[2 * i + 1] = Math.round(1638.4 * Math.sin((2 * Math.PI * 1300 * i) / rate));
    }
    const body = Array.from({ length: 610 }, (_, i) => (i === 599 || i === 600 ? tones : silence));
    const file = new Blob([header, ...body], { type: "audio/wav" });
    files.set("cue.wav", file);
    const read = Blob.prototype.arrayBuffer,
      reads: number[] = [];
    Object.assign(window, { reads });
    Blob.prototype.arrayBuffer = function () {
      reads.push(this.size);
      if (this.size > 9_216_044) throw Error("unbounded read");
      return read.call(this);
    };
    return file.size;
  });
  expect(size).toBeGreaterThan(96 * 1024 * 1024);
  expect(await save(page, p, path, { startUs: 599_500_000, endUs: 600_500_000 })).toEqual(["cue.wav"]);
  const reads = await page.evaluate(() => (window as any).reads as number[]);
  expect(reads.reduce((sum, n) => sum + n, 0)).toBeLessThan(2_300_000);
  const sound = audio(path);
  expect(sound.samples).toBe(48_000);
  for (const t of [0.05, 0.5, 0.95]) {
    expect(sound.amplitude(t, 700, 0)).toBeCloseTo(0.1, 2);
    expect(sound.amplitude(t, 1300, 1)).toBeCloseTo(0.05, 2);
    expect(sound.amplitude(t, 1300, 0)).toBeLessThan(0.005);
  }
  expect(requests).toEqual([]);
});

test("等待原件、解码、混音、编码、封装均能取消，无残留播放器或地址，可立即重试", async ({
  page,
}, info) => {
  const requests = await offline(page, sources(info));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const p = example();
  const attempts = await page.evaluate(async (p) => {
    const { renderer, files } = window as unknown as Host;
    const urls = new Set<string>();
    const create = URL.createObjectURL,
      revoke = URL.revokeObjectURL;
    URL.createObjectURL = (file) => {
      const url = create(file);
      urls.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      urls.delete(url);
      revoke(url);
    };
    const attempts = [];
    try {
      for (const when of ["start", "wait", "element", 7, 30, 96, 100] as const) {
        const controller = new AbortController();
        if (when === "start") controller.abort();
        const watcher = new MutationObserver(() => {
          if (when === "element" && document.querySelector("[data-frame-decoder]")) controller.abort();
        });
        watcher.observe(document.body, { childList: true });
        try {
          await renderer.renderBrowser(
            p,
            (path) => {
              if (when !== "wait") return files.get(path);
              setTimeout(() => controller.abort(), 10);
              return new Promise<Blob>(() => {});
            },
            {
              signal: controller.signal,
              onProgress: (value) => {
                if (typeof when === "number" && value >= when) controller.abort();
              },
            },
          );
          attempts.push("returned a partial result");
        } catch (error) {
          attempts.push([
            (error as Error).name,
            urls.size,
            document.querySelectorAll("[data-frame-decoder]").length,
          ]);
        } finally {
          watcher.disconnect();
        }
      }
    } finally {
      URL.createObjectURL = create;
      URL.revokeObjectURL = revoke;
    }
    return attempts;
  }, p);
  expect(attempts).toEqual(Array(7).fill(["AbortError", 0, 0]));
  const path = info.outputPath("retry.webm");
  await save(page, p, path, { startUs: 0, endUs: 200_000 });
  expect(frames(path).colors).toBe("RRRRR");
  expect(audio(path).samples).toBe(9600);
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});

test("丢失原件、容器伪装、声音过短或编码器不支持时拒绝输出，路径绝不联网", async ({ page }, info) => {
  const requests = await offline(page, sources(info));
  const p = example();
  p.assets[0].source_path = "https://media.invalid/untrusted.mp4";
  const errors = await page.evaluate(async (p) => {
    const { renderer, files } = window as unknown as Host;
    const errors: string[] = [];
    for (const mode of ["missing", "playlist", "short", "AudioEncoder", "VideoEncoder"]) {
      const descriptor = Object.getOwnPropertyDescriptor(window, mode);
      if (mode.endsWith("Encoder"))
        Object.defineProperty(window, mode, { value: undefined, configurable: true });
      try {
        await renderer.renderBrowser(p, (path) => {
          if (path === "cue.wav" && mode === "short") return files.get("voice.wav");
          if (!path.startsWith("https:")) return files.get(path);
          if (mode === "missing") return;
          if (mode === "playlist")
            return new Blob(["#EXTM3U\nhttps://media.invalid/a.ts"], { type: "video/mp4" });
          return files.get("bars.mp4");
        });
        errors.push("unexpected success");
      } catch (e) {
        errors.push((e as Error).message);
      } finally {
        if (descriptor) Object.defineProperty(window, mode, descriptor);
      }
    }
    return errors;
  }, p);
  expect(errors[0]).toMatch(/缺少素材.*bars.mp4/);
  expect(errors[1]).toMatch(/bars.mp4.*类型/);
  expect(errors[2]).toMatch(/cue.wav.*短于/);
  expect(errors[3]).toContain("Opus");
  expect(errors[4]).toContain("VP8");
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("长原片尾段只读取索引和目标帧，不将整段视频拷进 JavaScript", async ({ page }, info) => {
  const [raw] = sources(info);
  const source = info.outputPath("loop.mp4");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-stream_loop",
    "299",
    "-i",
    raw,
    "-map",
    "0:v",
    "-c:v",
    "copy",
    "-an",
    "-movflags",
    "+faststart",
    source,
  ]);
  const requests = await offline(page, [source]);
  const p = example();
  Object.assign(p.assets[0], {
    file_name: "loop.mp4",
    source_path: "loop.mp4",
    duration_us: 360_000_000,
    has_audio: false,
  });
  const shot = p.episodes[0].scenes[0].shots[0];
  Object.assign(shot.picture_takes[0], { trim_in_us: 0, trim_out_us: 360_000_000 });
  await page.evaluate(() => {
    const { files } = window as unknown as Host;
    const movie = files.get("loop.mp4")!;
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      if (this.size >= movie.size) throw new Error("unexpected full-file read");
      return read.call(this);
    };
  });
  const path = info.outputPath("late.webm");
  expect(await save(page, p, path, { startUs: 352_200_000, endUs: 353_000_000 })).toEqual(["loop.mp4"]);
  expect(frames(path).colors).toBe("G".repeat(5) + "B".repeat(10) + "R".repeat(5));
  expect(requests).toEqual([]);
});

test("显式 MP4 选项区分无声选段与本机不支持 AAC，不能降为静音或改容器", async ({ page }, info) => {
  const requests = await offline(page, [sources(info)[3]]);
  const p = example();
  p.episodes[0].bgm_clips[0].muted = true;
  const range = { startUs: 800_000, endUs: 2_000_000 };
  const result = await page.evaluate(
    async ({ p, range }) => {
      const { renderer, files } = window as unknown as Host;
      const full = renderer.planBrowserRender(p);
      const silent = renderer.planBrowserRender(p, range);
      const support = await renderer.checkBrowserMp4(silent);
      const missing = Object.getOwnPropertyDescriptor(window, "AudioEncoder");
      const errors: string[] = [];
      const resolved: string[] = [];
      try {
        Object.defineProperty(window, "AudioEncoder", { value: undefined, configurable: true });
        const blocked = await renderer.checkBrowserMp4(full);
        try {
          await renderer.renderBrowser(
            p,
            (name) => {
              resolved.push(name);
              return files.get(name);
            },
            { format: "mp4" },
          );
        } catch (error) {
          errors.push((error as Error).message);
        }
        const controller = new AbortController();
        controller.abort();
        try {
          await renderer.checkBrowserMp4(silent, controller.signal);
        } catch (error) {
          errors.push((error as Error).name);
        }
        return { support, blocked, errors, resolved };
      } finally {
        if (missing) Object.defineProperty(window, "AudioEncoder", missing);
      }
    },
    { p, range },
  );
  expect(result.support).toEqual({ supported: true });
  expect(result.blocked).toEqual({ supported: false, reason: expect.stringContaining("AAC") });
  expect(result.errors).toEqual([expect.stringContaining("AAC"), "AbortError"]);
  expect(result.resolved).toEqual([]);
  const path = info.outputPath("silent.mp4");
  await save(page, p, path, range, "mp4");
  const { streams, format } = probe(path);
  expect(format.format_name).toContain("mp4");
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({
    codec_name: "h264",
    width: 320,
    height: 180,
    avg_frame_rate: "25/1",
  });
  expect(frames(path).colors).toBe("K".repeat(15) + "C".repeat(15));
  expect(requests).toEqual([]);
});

test("本机 AAC 可用时，H.264 选段保留分数帧率与声画同步，不能多一个尾包", async ({ page }, info) => {
  const requests = await offline(page, sources(info));
  const p = example();
  p.settings.fps = "30000/1001";
  const range = { startUs: 200_200, endUs: 1_750_000 };
  const result = await page.evaluate(
    async ({ p, range }) => {
      const { renderer } = window as unknown as Host;
      const native =
        typeof AudioEncoder !== "undefined" &&
        (
          await AudioEncoder.isConfigSupported({
            codec: "mp4a.40.2",
            sampleRate: 48_000,
            numberOfChannels: 2,
            bitrate: 160_000,
          })
        ).supported;
      const plan = renderer.planBrowserRender(p, range);
      return { native, support: await renderer.checkBrowserMp4(plan) };
    },
    { p, range },
  );
  if (!result.native) {
    expect(result.support).toEqual({ supported: false, reason: expect.stringContaining("AAC") });
    expect(requests).toEqual([]);
    return;
  }
  expect(result.support).toEqual({ supported: true });
  const path = info.outputPath("excerpt.mp4");
  await save(page, p, path, range, "mp4");
  const { format, streams } = probe(path);
  expect(format.format_name).toContain("mp4");
  expect(Number(format.duration)).toBeCloseTo(1.5498, 4);
  expect(streams).toHaveLength(2);
  expect(streams[0]).toMatchObject({ codec_name: "h264", avg_frame_rate: "30000/1001" });
  expect(streams[1]).toMatchObject({
    codec_name: "aac",
    profile: "LC",
    sample_rate: "48000",
    channels: 2,
  });
  expect(frames(path).colors).toBe("G".repeat(12) + "B".repeat(6) + "K".repeat(18) + "C".repeat(10));
  const sound = audio(path);
  expect(sound.samples).toBe(74_390);
  // Uncompensated priming would shift the voice cut beyond this 40 ms window.
  expect(sound.amplitude(0.25, 1500)).toBeCloseTo(0.022, 2);
  expect(sound.amplitude(0.05, 700)).toBeCloseTo(0.022, 2);
  expect(sound.amplitude(1.45, 700)).toBeCloseTo(0.031, 2);
  expect(requests).toEqual([]);
});

// Exercise the same File -> URL -> probe -> filmstrip route for the original
// and the downloaded review copy. No source path is ever used as a network URL.
async function importReview(page: Page, path: string, duration: number) {
  await page.locator("input").setInputFiles(path);
  const result = await page.evaluate(async () => {
    const { files, probeBrowserAsset, localFilmstrip } = window as unknown as Host;
    const file = document.querySelector("input")!.files![0];
    const register = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      files.set(url, blob);
      return url;
    };
    const signal = new AbortController().signal;
    const asset = await probeBrowserAsset(file, "video", register, signal);
    const sheet = await localFilmstrip(asset.source_path, 0, asset.duration_us, signal);
    if (!sheet) throw new Error("未能读取胶片");
    const image = new Image();
    image.src = register(sheet);
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 72;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const cells = Array.from({ length: 8 }, (_, i) => {
      const [r, g, b] = ctx.getImageData(i * 128 + 64, 36, 1, 1).data;
      return (r > 125 ? 4 : 0) + (g > 125 ? 2 : 0) + (b > 125 ? 1 : 0);
    });
    return { asset, cells, size: file.size, poster: files.get(asset.thumbnail_path!)?.size };
  });
  const { asset } = result;
  expect(asset).toMatchObject({ duration_us: duration, has_audio: true, width: 320, height: 180 });
  expect(result.poster).toBeGreaterThan(0);
  expect(result.cells).toEqual([4, 4, 2, 2, 1, 1, 3, 3]); // red, green, blue, cyan
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
  const project = blankProject();
  Object.assign(project.settings, { width: 320, height: 180, fps: "25/1", aspect: "16:9" });
  project.assets = [asset];
  const shot = project.episodes[0].scenes[0].shots[0];
  const take = example().episodes[0].scenes[0].shots[0].picture_takes[0];
  shot.picture_takes = [{ ...take, asset_id: asset.id, trim_in_us: 0, trim_out_us: duration }];
  shot.active_picture_id = take.id;
  return { project, size: result.size };
}

test("大文件导入、胶片、带声下载、重新导入与尾段再导出全程离线", async ({ page }, info) => {
  const source = info.outputPath("四秒.mp4");
  // CBR filler makes an actual 7.5 MiB file without a large pixel buffer.
  // The first seek into a fully preloaded blob can fail in WebKit/GStreamer.
  const filters = ["color=red:s=320x180:r=25:d=4"];
  for (const [i, color] of ["lime", "blue", "cyan"].entries())
    filters.push("drawbox=w=iw:h=ih:t=fill:color=" + color + ":enable='gte(t," + (i + 1) + ")'");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    filters.join(","),
    "-f",
    "lavfi",
    "-i",
    "sine=f=500:r=48000:d=4",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-g",
    "25",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:v",
    "16M",
    "-minrate",
    "16M",
    "-maxrate",
    "16M",
    "-bufsize",
    "16M",
    "-x264-params",
    "nal-hrd=cbr",
    "-movflags",
    "+faststart",
    "-threads",
    "1",
    source,
  ]);
  const requests = await offline(page);
  const { project, size } = await importReview(page, source, 4_000_000);
  expect(size).toBeGreaterThan(7 * 1024 * 1024);
  const format = await page.evaluate(async (project) => {
    const { renderer } = window as unknown as Host;
    const support = await renderer.checkBrowserMp4(renderer.planBrowserRender(project));
    return support.supported ? "mp4" : "webm";
  }, project);
  const copy = info.outputPath("审片." + format);
  await save(page, project, copy, { startUs: 200_000, endUs: 3_800_000 }, format);
  expect(frames(copy).colors).toBe("R".repeat(20) + "G".repeat(25) + "B".repeat(25) + "C".repeat(20));
  expect(audio(copy).samples).toBe(172_800);
  const again = await importReview(page, copy, 3_600_000);
  const excerpt = info.outputPath("尾段.webm");
  await save(page, again.project, excerpt, { startUs: 2_600_000, endUs: 3_000_000 });
  expect(frames(excerpt).colors).toBe("BBBBBCCCCC");
  const sound = audio(excerpt);
  expect(sound.samples).toBe(19_200);
  expect(sound.amplitude(0.2, 500)).toBeCloseTo(0.088, 2);
  await page.evaluate(() => {
    const { files } = window as unknown as Host;
    for (const url of files.keys()) URL.revokeObjectURL(url);
    files.clear();
  });
  expect(requests).toEqual([]);
});

test("明确选择高清后按实际横竖尺寸下载，59.94 的每一帧都按分数时钟定位", async ({ page }, info) => {
  const requests = await offline(page, sources(info));
  const p = example();
  Object.assign(p.settings, { width: 3840, height: 2160, fps: "59.94" });
  const movie = info.outputPath("横屏.webm");
  await save(page, p, movie, { startUs: 0, endUs: 500_500 }, "webm", 1920);
  const video = probe(movie).streams[0];
  expect(video).toMatchObject({ width: 1920, height: 1080, codec_name: "vp8" });
  expect(frames(movie).colors).toBe("R".repeat(12) + "G".repeat(18));
  expect(audio(movie).samples).toBe(24_024);
  // Matroska DefaultDuration is an integer number of nanoseconds. Some
  // ffprobe versions describe 60000/1001 as 19001/317. Check actual timestamps.
  const packets = JSON.parse(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts", "-of", "json", movie],
      { encoding: "utf8" },
    ),
  ).packets as { pts: number }[];
  const [n, d] = video.time_base.split("/").map(Number);
  expect(packets).toHaveLength(30);
  for (const [i, packet] of packets.entries())
    expect(Math.abs((packet.pts * n) / d - (i * 1001) / 60000)).toBeLessThan(0.0000501);

  Object.assign(p.settings, { width: 2160, height: 3840, aspect: "9:16", fps: "29.97" });
  p.episodes[0].bgm_clips[0].muted = true;
  const range = { startUs: 800_000, endUs: 1_200_400 };
  const portrait = info.outputPath("竖屏.mp4");
  expect(await save(page, p, portrait, range, "mp4", 1920)).toEqual([]);
  const { streams } = probe(portrait);
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({
    codec_name: "h264",
    width: 1080,
    height: 1920,
    avg_frame_rate: "30000/1001",
    time_base: "1/30000",
  });
  expect(frames(portrait).colors).toBe("K".repeat(12));
  expect(requests).toEqual([]);
});
