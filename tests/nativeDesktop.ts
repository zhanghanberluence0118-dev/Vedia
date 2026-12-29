import type { Page } from "@playwright/test";
import { blankProject } from "../src/store/useWorkbenchStore";

export async function macDesktop(page: Page, initial: string[] = [], menu = true) {
  await page.addInitScript(
    ({ initial, project, menu }) => {
      const w = window as any;
      Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
      const handlers = new Map<number, (value: any) => unknown>();
      const events = new Map<number, string>();
      let id = 0;
      const host = (w.vediaMac = {
        queue: initial.map((path, i) => ({ id: "initial-" + i, path, issue: null })),
        ack: [] as string[],
        calls: [] as string[],
        opened: [] as string[],
        saved: [] as any[],
        contexts: [] as any[],
        confirm: false,
        parent: "/Movies/新建",
        prompt: [] as string[],
        closed: 0,
        hold: false,
        async emit(event: string, payload?: any) {
          const work = [];
          for (const [id, name] of Array.from(events)) {
            if (name === event) work.push(handlers.get(id)?.({ id, event, payload }));
          }
          await Promise.all(work);
        },
        send(path: string | null, issue: string | null = null) {
          this.queue.push({ id: "next-" + ++id, path, issue });
          return this.emit("vedia:open-available");
        },
        listeners(event: string) {
          return Array.from(events.values()).filter((name) => name === event).length;
        },
      });
      w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback(fn: (value: any) => unknown) {
          handlers.set(++id, fn);
          return id;
        },
        unregisterCallback(key: number) {
          handlers.delete(key);
        },
        convertFileSrc() {
          return "";
        },
        async invoke(cmd: string, args: any) {
          if (cmd === "plugin:event|listen") {
            events.set(args.handler, args.event);
            return args.handler;
          }
          if (cmd === "plugin:event|unlisten") {
            events.delete(args.eventId);
            return;
          }
          host.calls.push(cmd);
          if (cmd === "edit_context") {
            host.contexts.push(args);
            return menu && args.attached !== false;
          }
          if (cmd === "pending_document") return host.queue[0] ?? null;
          if (cmd === "acknowledge_document") {
            if (host.queue[0]?.id !== args.id) throw Error("错位确认");
            host.ack.push(args.id);
            host.queue.shift();
            if (host.queue.length) void host.emit("vedia:open-available");
            return;
          }
          if (cmd === "plugin:dialog|message") {
            host.prompt.push(args.message);
            return host.confirm ? "放弃修改" : "返回编辑";
          }
          if (cmd === "plugin:dialog|open")
            return args.options?.directory ? host.parent : "/Movies/内选.vedia";
          if (cmd === "plugin:dialog|save") return "/Movies/另存.vedia.json";
          if (cmd === "plugin:window|destroy") {
            host.closed++;
            return;
          }
          if (cmd === "save_project") {
            host.saved.push(JSON.parse(JSON.stringify(args)));
            return args.project;
          }
          if (cmd === "open_project" || cmd === "open_browser_archive") {
            host.opened.push(args.path);
            if (host.hold)
              await new Promise<void>((resolve) => {
                w.resumeOpen = resolve;
              });
            if (args.path.includes("失败")) throw Error("找不到工程");
            const copy = JSON.parse(JSON.stringify(project));
            copy.name = args.path.split("/").pop();
            if (cmd === "open_browser_archive")
              return { project: copy, path: args.parent + "/原片/剪辑.vedia.json" };
            return copy;
          }
        },
      };
    },
    { initial, project: blankProject(), menu },
  );
}

export const macState = (page: Page) =>
  page.evaluate(() => {
    const { queue, opened, calls, ack, contexts, prompt, saved, closed } = (window as any).vediaMac;
    return { queue, opened, calls, ack, contexts, prompt, saved, closed };
  });
export const macEvent = (page: Page, event: string, payload?: unknown) =>
  page.evaluate(({ event, payload }) => (window as any).vediaMac.emit(event, payload), {
    event,
    payload,
  });
