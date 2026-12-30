import { test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { Project } from "../src/types/vedia";

// Opt-in, non-gating comparison across revisions. Use the same sample and
// viewport each time. Functional bounds are asserted in libraryTakes.spec.ts.
if (process.env.VEDIA_PROFILE_TAKES === "1") {
  test("版本池采样 · 末班车 1000 个画面版本", async ({ page, browser }) => {
    const root = "public/samples/last-train";
    const sample: Project = JSON.parse(await readFile(root + "/project.vedia.json", "utf8"));
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.route("**/media/**", (route) =>
      route.fulfill({ path: root + new URL(route.request().url()).pathname }),
    );
    await page.goto("/");
    await page.locator("header").waitFor();
    await page.evaluate(async (project) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      store.getState().loadProject(project, null);
    }, sample);
    const thumbnail = page.locator("[data-source-skim]").nth(1);
    const rect = (await thumbnail.boundingBox())!;
    const y = rect.y + rect.height / 2;
    await page.mouse.move(rect.x + rect.width * 0.2, y);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * 0.7, y, { steps: 6 });
    await page.mouse.up();
    const metrics = await page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const state = store.getState();
      state.setIsPlaying(false);
      const project = structuredClone(state.project);
      const shot = project.episodes[0].scenes[0].shots[0];
      const take = shot.picture_takes[0];
      const afterDrag = {
        active: shot.active_picture_id,
        playing: state.isPlaying,
        history: state.undoStack.length,
      };
      shot.picture_takes = Array.from({ length: 1000 }, (_, i) => ({
        ...take,
        id: "v" + (i + 1),
        label: "v" + (i + 1),
      }));
      shot.active_picture_id = "v1000";
      const start = performance.now();
      state.loadProject(project, null);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const elapsedMs = Math.round(performance.now() - start);
      const panel = document.querySelector(".take-inspector") ?? document.querySelectorAll("aside")[1];
      const list = panel.querySelector(".take-shelf,.overflow-y-auto")!;
      return {
        afterDrag,
        elapsedMs,
        descendants: panel.querySelectorAll("*").length,
        thumbnails: panel.querySelectorAll("[data-source-skim]").length,
        scrollTop: list.scrollTop,
        maxScrollTop: list.scrollHeight - list.clientHeight,
      };
    });
    console.log(JSON.stringify({ browser: browser.version(), node: process.version, ...metrics }));
  });
}
