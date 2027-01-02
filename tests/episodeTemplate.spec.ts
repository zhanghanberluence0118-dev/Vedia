import { expect, test } from "@playwright/test";
import {
  applyTemplateToProject,
  clearTemplates,
  draftFromProject,
  readTemplates,
  removeTemplate,
  saveTemplate,
  templateFromDraft,
} from "../src/lib/episodeTemplate";
import { blankProject } from "../src/store/useWorkbenchStore";
import { validateProject } from "../src/lib/projectValidation";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  } as Storage;
}

test("剧集模板只保存在本地，应用后写入可选制作偏好且旧工程仍能校验", () => {
  const store = memory();
  clearTemplates(store);
  const project = blankProject();
  validateProject(project);
  const draft = draftFromProject(project, "竖屏夜戏");
  draft.aspect = "9:16";
  draft.fps = "25/1";
  draft.subtitle_position = "top";
  draft.subtitle_max_chars = 14;
  draft.export_captions = "all";
  const template = templateFromDraft(project, draft);
  saveTemplate(template, store);
  expect(readTemplates(store)).toHaveLength(1);
  applyTemplateToProject(project, template);
  expect(project.settings.aspect).toBe("9:16");
  expect(project.production?.subtitle_position).toBe("top");
  expect(project.production?.export_captions).toBe("all");
  validateProject(project);
  removeTemplate(template.id, store);
  expect(readTemplates(store)).toHaveLength(0);
});

test("模板名称不能为空，损坏的本地缓存会被忽略", () => {
  const store = memory();
  store.setItem("vedia.episodeTemplates.v1", "{not json");
  expect(readTemplates(store)).toEqual([]);
  expect(() => templateFromDraft(blankProject(), { ...draftFromProject(blankProject()), name: "  " })).toThrow(
    /模板名称/,
  );
});
