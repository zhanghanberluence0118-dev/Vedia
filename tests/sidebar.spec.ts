import { expect, test, type Page } from "@playwright/test";

async function loadLongEpisode(page: Page) {
  await page.goto("/");
  await expect(page.locator("header")).toBeVisible();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const state = store.getState();
    const project = structuredClone(state.project);
    const episode = project.episodes[0];
    const source = episode.scenes[0].shots[0];
    episode.scenes = Array.from({ length: 10 }, (_, i) => ({
      id: "scene-" + (i + 1),
      number: i + 1,
      title: "长集场次 " + (i + 1),
      shots: Array.from({ length: 100 }, (_, j) => {
        const n = i * 100 + j + 1;
        return {
          ...source,
          id: "card-" + n,
          number: j + 1,
          title: "长集镜头 " + n,
          dialogue_text: n % 100 === 0 ? "灯光渐暗" : "",
          picture_description: "窗边的女主角放下衣服，转过身来。这时门外传来了脚步声。",
          review_marks:
            n === 803
              ? [
                  {
                    id: "mark-803",
                    category: "接戏",
                    text: "窗帘方向",
                    offset_us: 500000,
                    picture_id: null,
                    voice_id: null,
                    picture_in_us: 0,
                    voice_in_us: 0,
                    redo: false,
                    resolved: false,
                  },
                ]
              : [],
        };
      }),
    }));
    state.loadProject(project, null);
  });
  const list = page.getByRole("region", { name: "分镜列表" });
  const current = list.locator('[data-shot-drop][aria-current="true"]');
  const search = page.getByLabel("查找分镜");
  await expect(current).toHaveAttribute("data-shot-drop", "card-1");
  return { list, current, search };
}

test("千镜头工程只挂载视口附近的镜头，跟随片尾、翻页和回到当前镜头", async ({ page }) => {
  const { list, current } = await loadLongEpisode(page);
  const cards = list.locator("[data-shot-drop]");
  expect(await cards.count()).toBeLessThan(25);
  await page.keyboard.press("End");
  await expect(current).toHaveAttribute("data-shot-drop", "card-1000");
  await expect(current).toBeInViewport({ ratio: 0.95 });
  await expect(current.getByTitle("下移镜头")).toBeDisabled();
  await expect(current.getByTitle("上移镜头")).toBeEnabled();
  await list.focus();
  await list.press("ArrowUp");
  await expect(current).toHaveAttribute("data-shot-drop", "card-999");
  await list.press("PageUp");
  await expect(current).not.toHaveAttribute("data-shot-drop", "card-999");
  await list.press("PageDown");
  await expect(current).toHaveAttribute("data-shot-drop", "card-999");
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await expect(current).toHaveCount(0);
  await expect(list.locator('[data-shot-drop="card-501"]')).toBeInViewport();
  expect(await cards.count()).toBeLessThan(25);
  await page.getByRole("button", { name: "定位当前镜头" }).click();
  await expect(current).toHaveAttribute("data-shot-drop", "card-999");
  await expect(current).toBeInViewport({ ratio: 0.95 });
  await page.keyboard.press("Home");
  await expect(current).toHaveAttribute("data-shot-drop", "card-1");
  await expect(current.getByTitle("上移镜头")).toBeDisabled();
});

test("搜索可按总序号、场/镜号或批注定位，键盘选镜限定在结果中", async ({ page }) => {
  const { list, current, search } = await loadLongEpisode(page);
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  await search.fill("#1001");
  await expect(page.getByText("没有匹配的镜头")).toBeVisible();
  await search.fill("#942");
  await search.press("Enter");
  await expect(list).toBeFocused();
  await expect(current).toHaveAttribute("data-shot-drop", "card-942");
  await expect(current.getByTitle("上移镜头")).toBeDisabled();
  await list.press("Escape");
  await expect(current).toBeInViewport({ ratio: 0.95 });
  await expect(current.getByTitle("上移镜头")).toBeEnabled();

  await search.fill("灯光渐暗");
  await expect(page.getByText("找到 10 镜")).toBeVisible();
  await search.press("ArrowDown");
  await search.press("ArrowDown");
  await expect(search).toBeFocused();
  await expect(current).toHaveAttribute("data-shot-drop", "card-200");
  await search.press("Enter");
  await list.press("ArrowDown");
  await expect(current).toHaveAttribute("data-shot-drop", "card-300");
  await search.fill("窗帘方向");
  await expect(list.locator("[data-shot-drop]")).toHaveCount(1);
  await expect(list.locator("[data-shot-drop]")).toHaveAttribute("data-shot-drop", "card-803");
  await search.fill("#03/04");
  await search.press("Enter");
  await expect(current).toHaveAttribute("data-shot-drop", "card-204");
  await page.getByRole("button", { name: "审片 1", exact: true }).click();
  await page.getByTitle("定位到批注").click();
  await expect(search).toHaveValue("");
  await expect(current).toHaveAttribute("data-shot-drop", "card-803");
  await expect(current).toBeInViewport({ ratio: 0.95 });
  await expect
    .poll(() =>
      current.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return document
          .elementFromPoint(rect.x + 20, rect.y + 20)
          ?.closest("[data-shot-drop]")
          ?.getAttribute("data-shot-drop");
      }),
    )
    .toBe("card-803");
});

test("滚动到长场次中段还能重命名、复制、移动和增删镜头", async ({ page }) => {
  const { list, current, search } = await loadLongEpisode(page);
  await search.fill("#866");
  await search.press("Enter");
  await list.press("Escape");
  const scene = list.getByTitle("重命名场次").filter({ hasText: "长集场次 9" });
  await expect(scene).toBeInViewport();
  await scene.click();
  const name = list.getByLabel("重命名场次");
  await name.fill("庭院深处");
  await list.evaluate((el) => (el.scrollTop = 0));
  await expect(list.locator('[data-shot-drop="card-1"]')).toBeInViewport();
  await expect(name).toBeFocused();
  await name.press("Enter");
  await page.getByRole("button", { name: "定位当前镜头" }).click();
  await expect(list.getByTitle("重命名场次")).toHaveText("庭院深处");
  await current.getByTitle("复制镜头及版本").click();
  await expect(current).toContainText("长集镜头 866 · 副本");
  await expect(current).toContainText("09 / 67");
  await current.getByTitle("上移镜头").click();
  await expect(current).toContainText("09 / 66");
  await current.getByTitle("删除镜头").click();
  await expect(current).toHaveAttribute("data-shot-drop", "card-866");
  await list.getByTitle("在此场新增镜头").click();
  await expect(current).toContainText("09 / 101");
  await expect(current.getByTitle("下移镜头")).toBeDisabled();
  await expect(current).toBeInViewport({ ratio: 0.95 });
  await page.getByRole("button", { name: "新建场次", exact: true }).click();
  await expect(current).toContainText("11 / 01");
  await current.getByTitle("删除镜头").click();
  await expect(list.getByTitle("重命名场次").filter({ hasText: "第 11 场" })).toBeVisible();
});
