import { expect, test } from "@playwright/test";
import { openEpisode } from "./episode";
const duration = Number(process.env.VEDIA_SESSION_SECONDS);
test("持续剪辑会话 · 分割撤销、标记循环、正放和倒放", async ({ page }) => {
  test.skip(!Number.isFinite(duration) || duration < 30, "设置 VEDIA_SESSION_SECONDS 启用");
  test.setTimeout((duration + 90) * 1000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.text().startsWith("Session ")) console.log(msg.text());
  });
  await openEpisode(page);
  const stats = await page.evaluate(async (seconds) => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    for (const asset of project.assets.filter((a) => a.kind === "video")) {
      const data = await (await fetch(asset.source_path)).blob();
      asset.source_path = URL.createObjectURL(data);
    }
    store.getState().loadProject(project, null);
    const start = performance.now();
    let cycles = 0,
      samples = 0,
      drift = 0,
      stalled = 0,
      loops = 0,
      last = -1,
      history = 0,
      naturalEnds = 0;
    const phases = [
      { samples: 0, drift: 0 },
      { samples: 0, drift: 0 },
      { samples: 0, drift: 0 },
    ];
    const report = () => ({
      cycles,
      samples,
      drift,
      stalled,
      loops,
      history,
      naturalEnds,
      phases,
      media: document.querySelectorAll("audio,video").length,
      nodes: document.getElementsByTagName("*").length,
    });
    while (performance.now() - start < seconds * 1000) {
      const s = store.getState();
      s.setIsPlaying(false);
      s.setPlayheadUs(1200000);
      s.splitAtPlayhead();
      if (assembleEpisode(store.getState().project).length !== 4) throw Error("分割失败");
      s.undo();
      if (store.getState().project !== s.project) throw Error("撤销没有恢复工程");
      const active = s.project.episodes[0].scenes[0].shots[1];
      s.activateTake(active.id, "picture", active.picture_takes[cycles % 2].id);
      s.setIsPlaying(false);
      s.setPlayheadUs(1600000);
      s.setMark("in");
      s.setPlayheadUs(6360000);
      s.setMark("out");
      s.playMarked();
      const cycleStart = performance.now();
      let phase = 0;
      while (performance.now() - cycleStart < 16000) {
        await new Promise((r) => setTimeout(r, 250));
        const state = store.getState(),
          now = performance.now() - cycleStart;
        if (!state.isPlaying && phase === 2 && state.playheadUs === 9000000) {
          naturalEnds++;
          break;
        }
        if (!state.isPlaying) throw Error("播放意外中断 " + JSON.stringify(report()));
        const t = state.playheadUs;
        const video = document.querySelector("video")!;
        if (video.error) throw Error(video.error.message);
        if (last === t) stalled++;
        if (phase === 0 && last > t) loops++;
        last = t;
        history = Math.max(history, state.undoStack.length);
        const pos = (t % 3000000) / 1e6;
        if (pos > 0.45 && pos < 2.7) {
          samples++;
          phases[phase].samples++;
          if (Math.abs(video.currentTime - pos) > 0.32 || state.playbackRate > 0 === video.paused) {
            drift++;
            phases[phase].drift++;
          }
        }
        if (phase === 0 && now >= 9000) {
          s.setPlayheadUs(7500000);
          s.shuttle(-1);
          phase = 1;
        } else if (phase === 1 && now >= 13000) {
          s.setPlayheadUs(1000000);
          s.shuttle(1);
          s.shuttle(1);
          phase = 2;
        }
      }
      cycles++;
      if (cycles % 10 === 0) console.log("Session " + JSON.stringify(report()));
    }
    store.getState().setIsPlaying(false);
    return report();
  }, duration);
  console.log(stats);
  expect(errors).toEqual([]);
  expect(stats.history).toBeLessThanOrEqual(40);
  expect(stats.media).toBeLessThanOrEqual(3);
  expect(stats.samples).toBeGreaterThan(0);
  expect(stats.loops).toBeGreaterThan(0);
  expect(stats.stalled / stats.samples).toBeLessThan(0.02);
  expect(stats.drift / stats.samples).toBeLessThan(0.05);
});
