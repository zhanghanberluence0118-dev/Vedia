import { expect, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

// Multi-shot scenarios supply their own script. A new user document must
// never inherit captions, review notes or test media from this fixture.
export async function openThreeShots(page: Page) {
  await page.goto("/");
  await page.getByLabel("工程名称").waitFor();
  await page.evaluate(async () => {
    const { blankProject, useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = blankProject();
    const scene = project.episodes[0].scenes[0],
      first = scene.shots[0];
    scene.title = "第 1 场 · 霓虹雨夜";
    scene.shots = [
      ["雨夜赛博霓虹街道全景，镜头缓缓推进", "今夜的雨，下得比三年前那晚还要大。"],
      ["主角撑伞转身特写，眼神锐利", "你迟到了整整三分钟。"],
      ["咖啡馆推门中景，暖黄灯光洒在湿漉漉的地面", "东西我带来了，先看货。"],
    ].map(([picture_description, dialogue_text], i) => ({
      ...structuredClone(first),
      id: "shot-" + (i + 1),
      number: i + 1,
      title: "镜头 " + (i + 1),
      picture_description,
      dialogue_text,
    }));
    store.getState().loadProject(project, null);
  });
}

// Exercise the React workbench with real media and an in-memory project.
// Native file dialogs, filesystem checks and encoders live in the desktop build.
export async function openEpisode(page: Page) {
  // A pipe has no seek table or finalized duration. WebKit can interpret the
  // first 400 ms of an unfinished WebM as the complete clip. Use actual files
  // here. browserMedia.spec separately exercises truncated/streamed imports.
  const generate = (input: string, format: string) => {
    const dir = mkdtempSync(join(tmpdir(), "vedia-episode-"));
    try {
      const output = join(dir, "clip." + format);
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", input, output]);
      return readFileSync(output).toString("base64");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const video = generate("testsrc2=s=320x180:d=3:r=25", "webm");
  const audio = generate("sine=f=500:d=10:r=16000", "wav");
  await openThreeShots(page);
  await page.evaluate(
    async ({ video, audio }) => {
      const { useWorkbenchStore: store, assembleEpisode } =
        await import("/src/store/useWorkbenchStore.ts");
      const url = (data: string, type: string) =>
        URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type }));
      const sound = url(audio, "audio/wav"),
        picture = url(video, "video/webm");
      const asset = (id: string, voice = false) => ({
        id,
        file_name: id,
        kind: voice ? "audio" : "video",
        duration_us: voice ? 10000000 : 3000000,
        source_path: voice ? sound : picture,
        has_audio: voice,
        thumbnail_path: null,
        width: 320,
        height: 180,
      });
      const state = store.getState();
      const shots = assembleEpisode(state.project);
      for (const [i, shot] of shots.entries())
        state.attachAssetsToShot(shot.shot_id, "picture", [asset(i + "a.webm"), asset(i + "b.webm")]);
      state.attachAssetsToShot(shots[0].shot_id, "voice", [asset("台词.wav", true)]);
      state.addBgmAssets([asset("配乐.wav", true)]);
    },
    { video, audio },
  );
  await expect(page.locator("video")).toHaveCount(1);
}
