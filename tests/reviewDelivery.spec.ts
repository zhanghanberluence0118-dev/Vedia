import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { assembleEpisode } from "../src/store/useWorkbenchStore";
import { subtitles, renderBrowserDocument } from "../src/lib/browserDocuments";
import { unpackPortable } from "../src/lib/portable";
import { PortableJob } from "../src/lib/portableIO";
import { writeReviewZip } from "../src/lib/portableZip";
import type { Project } from "../src/types/vedia";

async function train(): Promise<Project> {
  return JSON.parse(await readFile("public/samples/last-train/project.vedia.json", "utf8"));
}

test("字幕在入点和出点同时截断，重排为选段内的相对位置，整集文档不变", async () => {
  const project = await train();
  const shots = assembleEpisode(project);
  const [a, b] = shots;
  const t = b.timeline_start_us;
  const original = await renderBrowserDocument(project, "srt").text();
  expect(await subtitles(shots, { startUs: t - 680000, endUs: t + 360000 }).text()).toEqual(
    "1\n00:00:00,000 --> 00:00:00,680\n" +
      a.dialogue_text +
      "\n\n2\n00:00:00,680 --> 00:00:01,040\n" +
      b.dialogue_text +
      "\n\n",
  );
  expect(await subtitles(shots, { startUs: t, endUs: t + 40000 }).text()).toBe(
    "1\n00:00:00,000 --> 00:00:00,040\n" + b.dialogue_text + "\n\n",
  );
  expect(await subtitles(shots).text()).toBe(original);
});

test("审片文件是同名视频和字幕的 ZIP，不会被当作可编辑工程打开", async ({}, info) => {
  const project = await train();
  const srt = renderBrowserDocument(project, "srt");
  const bytes = Buffer.from("local test payload");
  const video = new Blob([bytes]);
  const file = await writeReviewZip(video, srt, new PortableJob({}));
  const path = info.outputPath("审片.zip");
  await writeFile(path, new Uint8Array(await file.arrayBuffer()));
  expect(execFileSync("unzip", ["-p", path, "Vedia.webm"])).toEqual(bytes);
  expect(execFileSync("unzip", ["-p", path, "Vedia.srt"], { encoding: "utf8" })).toEqual(
    await srt.text(),
  );
  await expect(unpackPortable(file)).rejects.toThrow();
  const controller = new AbortController();
  const job = new PortableJob({ signal: controller.signal, onProgress: () => controller.abort() });
  await expect(writeReviewZip(video, srt, job)).rejects.toMatchObject({ name: "AbortError" });
});
