import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";

// Mount the real hook independently of any one monitor's layout. The two
// views share a frozen asset and the native bridge can finish jobs out of order.
async function setup(page: Page, desktop = true, video = "") {
  await page.goto("/");
  await page.evaluate(
    async ({ desktop, video }) => {
      const React = (await import("/@id/react")).default;
      const { createRoot } = (await import("/@id/react-dom/client")).default;
      const api = await import("/src/lib/preview.ts");
      const w = window as any;
      const create = (id: string, path: string, kind = "video") =>
        Object.freeze({ id, kind, source_path: path, file_name: id, duration_us: 1_000_000 });
      const a = create("A", "/素材/第一镜.mkv");
      const assets: Record<string, unknown> = {
        a,
        b: create("B", "/素材/第二镜.mov"),
        reopened: { ...a },
        relinked: create("A", "/新位置/第一镜.mkv"),
        image: create("image", "/素材/封面.png", "image"),
        blob: create("browser", "blob:demo.mp4"),
        relative: create("relative", "media/demo.mp4"),
      };
      const jobs: any[] = [];
      const cancelled: string[] = [];
      const loaded = video
        ? URL.createObjectURL(
            new Blob([Uint8Array.from(atob(video), (c) => c.charCodeAt(0))], { type: "video/webm" }),
          )
        : "";
      const broken = video ? URL.createObjectURL(new Blob(["broken"], { type: "video/webm" })) : "";
      if (desktop) {
        w.__TAURI_INTERNALS__ = {
          convertFileSrc: (path: string) =>
            video ? (path.startsWith("/缓存") ? loaded : broken) : "asset:" + path,
          invoke(cmd: string, data: any) {
            if (cmd === "prepare_preview_proxy_cmd")
              return new Promise((resolve, reject) => jobs.push({ ...data, resolve, reject }));
            if (cmd === "cancel_preview_proxy_cmd") cancelled.push(data.jobId);
            if (cmd === "clear_preview_cache_cmd" || cmd === "preview_cache_status_cmd")
              return Promise.resolve({ files: 0, bytes: 0, limit_bytes: 268435456, limit_files: 32 });
            return Promise.resolve();
          },
        };
      }
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const monitors: any[] = [];
      function Monitor({ slot, name }: { slot: number; name: string }) {
        const preview = api.usePreviewMedia(assets[name]);
        monitors[slot] = preview;
        return React.createElement(
          "output",
          {
            "data-testid": "playback-" + slot,
            "data-status": preview.status,
            "data-can": String(preview.canPrepare),
            "data-url": preview.url,
          },
          preview.message,
          video &&
            React.createElement("video", { src: preview.url, onError: preview.onError, muted: true }),
        );
      }
      function render(...names: string[]) {
        root.render(
          React.createElement(
            React.StrictMode,
            null,
            ...names.map((name, slot) => React.createElement(Monitor, { key: slot, slot, name })),
          ),
        );
      }
      function finish(index: number) {
        const job = jobs[index];
        job.resolve({ source_path: job.path, preview_path: "/缓存/" + index + ".mp4" });
      }
      w.proxy = { api, monitors, jobs, cancelled, render, finish, assets };
      render("a");
    },
    { desktop, video },
  );
  await expect(page.getByTestId("playback-0")).toBeAttached();
}

const jobCount = (page: Page) => page.evaluate(() => (window as any).proxy.jobs.length);

test("同一素材共用轻量预览，循环复用，重连和重新打开后回到原片", async ({ page }) => {
  await setup(page);
  const main = page.getByTestId("playback-0");
  const second = page.getByTestId("playback-1");
  await page.evaluate(() => (window as any).proxy.render("a", "a"));
  await expect(second).toHaveAttribute("data-status", "original");
  expect(await jobCount(page)).toBe(0);
  await page.evaluate(() => (window as any).proxy.monitors.forEach((m: any) => m.onError()));
  await expect(main).toHaveAttribute("data-status", "preparing");
  await expect(second).toHaveAttribute("data-status", "preparing");
  expect(await jobCount(page)).toBe(1);
  await page.evaluate(() => (window as any).proxy.render("b", "a"));
  await expect(main).toHaveAttribute("data-url", "asset:/素材/第二镜.mov");
  expect(await page.evaluate(() => (window as any).proxy.cancelled)).toEqual([]);
  await page.evaluate(() => (window as any).proxy.finish(0));
  await expect(second).toHaveAttribute("data-url", "asset:/缓存/0.mp4");
  await expect(main).toHaveAttribute("data-status", "original");
  await page.evaluate(() => (window as any).proxy.render("relinked", "reopened"));
  await expect(main).toHaveAttribute("data-url", "asset:/新位置/第一镜.mkv");
  await expect(second).toHaveAttribute("data-url", "asset:/素材/第一镜.mkv");
  await page.evaluate(() => (window as any).proxy.render("a"));
  await expect(main).toHaveAttribute("data-status", "proxy");
  expect(
    await page.evaluate(() => {
      const { api, assets } = (window as any).proxy;
      return [assets.a.source_path, api.getPreviewUrl(assets.a)];
    }),
  ).toEqual(["/素材/第一镜.mkv", "asset:/缓存/0.mp4"]);
  expect(await jobCount(page)).toBe(1);
  await page.evaluate(() => (window as any).proxy.api.clearPreviewCache());
  await expect(main).toHaveAttribute("data-url", "asset:/素材/第一镜.mkv");
  await expect(main).toHaveAttribute("data-status", "original");
});

test("切镜、取消和清理缓存后忽略迟到的生成结果", async ({ page }) => {
  await setup(page);
  const main = page.getByTestId("playback-0");
  await page.evaluate(() => {
    void (window as any).proxy.monitors[0].prepare();
  });
  await expect(main).toHaveAttribute("data-status", "preparing");
  await page.evaluate(() => (window as any).proxy.render("b"));
  await expect(main).toHaveAttribute("data-url", "asset:/素材/第二镜.mov");
  await page.evaluate(() => {
    const p = (window as any).proxy;
    void p.monitors[0].prepare();
    p.finish(0);
  });
  await expect(main).toHaveAttribute("data-status", "preparing");
  await expect(main).toHaveAttribute("data-url", "asset:/素材/第二镜.mov");
  await page.evaluate(async () => {
    const p = (window as any).proxy;
    p.monitors[0].useOriginal();
    p.finish(1);
    void p.monitors[0].prepare();
    await p.api.clearPreviewCache();
    p.finish(2);
  });
  await expect(main).toHaveAttribute("data-status", "original");
  await expect(main).toHaveAttribute("data-url", "asset:/素材/第二镜.mov");
  expect(
    await page.evaluate(() => {
      const { jobs, cancelled } = (window as any).proxy;
      return jobs.map((job: any) => cancelled.includes(job.jobId));
    }),
  ).toEqual([true, true, true]);
});

test("失败后需手动重试，损坏的代理强制重建，切回原片不循环回退", async ({ page }) => {
  await setup(page);
  const main = page.getByTestId("playback-0");
  await page.evaluate(() => {
    const p = (window as any).proxy;
    const old = document.createElement("video");
    old.src = "asset:/旧画面.mp4";
    p.monitors[0].onError({ currentTarget: old });
  });
  expect(await jobCount(page)).toBe(0);
  await page.evaluate(() => {
    const p = (window as any).proxy;
    p.monitors[0].onError();
    p.jobs[0].reject({ code: "preview_failed", message: "FFmpeg exited 123" });
  });
  await expect(main).toHaveText("无法生成轻量预览，请检查原片后重试。");
  await page.evaluate(() => (window as any).proxy.monitors[0].onError());
  expect(await jobCount(page)).toBe(1);
  await page.evaluate(() => {
    const p = (window as any).proxy;
    void p.monitors[0].prepare();
    p.finish(1);
  });
  await expect(main).toHaveAttribute("data-status", "proxy");
  await page.evaluate(() => (window as any).proxy.monitors[0].onError());
  await expect(main).toHaveAttribute("data-status", "error");
  expect(await jobCount(page)).toBe(2);
  expect(
    await page.evaluate(() => {
      const p = (window as any).proxy;
      void p.monitors[0].prepare();
      p.finish(2);
      return p.jobs.map((job: any) => job.refresh);
    }),
  ).toEqual([false, false, true]);
  await expect(main).toHaveAttribute("data-url", "asset:/缓存/2.mp4");
  await page.evaluate(() => {
    const m = (window as any).proxy.monitors[0];
    m.useOriginal();
    m.onError();
  });
  await expect(main).toHaveAttribute("data-url", "asset:/素材/第一镜.mkv");
  await expect(main).toHaveAttribute("data-status", "error");
  expect(await jobCount(page)).toBe(3);
});

test("浏览器和非本地视频不发送任何预览请求", async ({ page }) => {
  await setup(page, false);
  const main = page.getByTestId("playback-0");
  await expect(main).toHaveAttribute("data-can", "false");
  expect(
    await page.evaluate(async () => {
      const { monitors, api } = (window as any).proxy;
      await monitors[0].prepare();
      monitors[0].onError();
      return [await api.previewCacheStatus(), await api.clearPreviewCache()];
    }),
  ).toEqual([null, null]);
  await expect(main).toContainText("桌面版");
  await setup(page);
  for (const type of ["image", "blob", "relative"]) {
    await page.evaluate((name) => (window as any).proxy.render(name), type);
    await expect(main).toHaveAttribute("data-can", "false");
    await page.evaluate(async () => {
      const m = (window as any).proxy.monitors[0];
      await m.prepare();
      m.onError();
    });
    await expect(main).toHaveAttribute("data-status", "error");
  }
  expect(await jobCount(page)).toBe(0);
});

test("真实视频解码失败会切到可播放和定位的预览", async ({ page }) => {
  // The browser fixture uses WebM for Chromium. Rust tests decode the H.264
  // and AAC streams generated by the actual desktop encoder.
  const video = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=160x90:r=25:d=1",
    "-threads",
    "1",
    "-f",
    "webm",
    "pipe:1",
  ]).toString("base64");
  await setup(page, true, video);
  const main = page.getByTestId("playback-0");
  await expect(main).toHaveAttribute("data-status", "preparing");
  await page.evaluate(() => (window as any).proxy.finish(0));
  const el = main.locator("video");
  await expect.poll(() => el.evaluate((v) => v.videoWidth)).toBe(160);
  await el.evaluate((v) => {
    v.currentTime = 0.4;
  });
  await expect.poll(() => el.evaluate((v) => !v.seeking && v.currentTime > 0.39)).toBe(true);
  await expect(main).toHaveAttribute("data-status", "proxy");
  expect(await jobCount(page)).toBe(1);
});

test("拷贝中断时指出原片尚未复制完整，重试可重新读片", async ({ page }) => {
  await setup(page);
  const main = page.getByTestId("playback-0");
  await page.evaluate(() => {
    const p = (window as any).proxy;
    p.monitors[0].onError();
    p.jobs[0].reject({ code: "preview_failed", message: "原片尚未复制完整，请核对文件后重试。" });
  });
  await expect(main).toHaveText("原片尚未复制完整，请核对文件后重试。");
  await page.evaluate(() => {
    void (window as any).proxy.monitors[0].prepare();
  });
  await expect.poll(() => jobCount(page)).toBe(2);
});
