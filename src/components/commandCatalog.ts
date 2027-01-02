import {
  AppWindow,
  Archive,
  AudioLines,
  BookmarkPlus,
  Captions,
  ChevronFirst,
  ChevronLast,
  CirclePause,
  Columns2,
  Copy,
  Crop,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Film,
  FolderOpen,
  FolderPlus,
  GalleryHorizontal,
  Grid2X2,
  Grid3X3,
  ImageDown,
  ImagePlus,
  Images,
  Languages,
  Link2,
  ListFilter,
  ListVideo,
  LocateFixed,
  Magnet,
  Maximize,
  Menu,
  MessageSquareText,
  Minus,
  Music,
  NotebookPen,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelsTopLeft,
  Play,
  Plus,
  Redo2,
  Repeat,
  Save,
  Scan,
  Scissors,
  Search,
  Share,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  SquareDashed,
  StepBack,
  StepForward,
  Subtitles,
  Timer,
  Trash2,
  Undo2,
  Video,
  Volume2,
  X,
  type LucideIcon,
} from "lucide-react";
import { macDesktop } from "../lib/menuKeys";
import { isTauriEnv } from "../lib/api";
import type { SearchCommand } from "../lib/commandSearch";
import type { WorkbenchCommand } from "../lib/commands";
import { selectedShot } from "../lib/shotSelection";
import { pictureCommand, takeKeys } from "../lib/editActions";
import { frameUs } from "../lib/time";
import { shotAt } from "../lib/timeline";
import { cutIndex } from "../lib/split";
import { canCopyPng } from "../lib/picturePaste";
import { copyFrameProblem, stillProblem } from "../lib/still";
import { assembleEpisode, useWorkbenchStore as store } from "../store/useWorkbenchStore";
import type { WorkspaceLayout } from "./useWorkspaceLayout";

export type PaletteCommand = SearchCommand & { icon: LucideIcon };
type Row = [id: WorkbenchCommand, label: string, icon: LucideIcon, aliases: string, keys?: string];

export function commandCatalog(layout: WorkspaceLayout): PaletteCommand[] {
  const state = store.getState();
  const { project, undoStack, redoStack, selectedShotId, marks, playheadUs } = state;
  const desktop = isTauriEnv();
  const disable: Partial<Record<WorkbenchCommand, string>> = {};
  const selected = selectedShot(project, selectedShotId);
  const shots = assembleEpisode(project);
  const current = shots[shotAt(shots, playheadUs)];
  const undo = undoStack[undoStack.length - 1]?.label;
  const redo = redoStack[redoStack.length - 1]?.label;
  if (!undo) disable.undo = "没有可撤销的操作";
  if (!redo) disable.redo = "没有可重做的操作";
  if (!selected)
    disable.script =
      disable.voice =
      disable.picture =
      disable.duplicate =
      disable.remove =
      disable["locate-shot"] =
      disable["add-picture"] =
      disable["add-voice"] =
        "请先选择镜头";
  if (!selected?.active_picture_id || selected.picture_takes.length < 2)
    disable.compare = "需要两个画面版本";
  if (!selected?.active_picture_id && !selected?.active_voice_id)
    disable.source = disable.note = "请先选用一个版本";
  if (!current?.picture_take) disable["trim-start"] = disable["trim-end"] = "播放头处没有画面";
  disable["export-still"] = stillProblem(current);
  disable["copy-still"] = copyFrameProblem(project, current);
  if (
    !current ||
    current.timeline_start_us === playheadUs ||
    current.timeline_start_us + current.duration_us <= playheadUs
  )
    disable.split = "请将播放头移至镜头内";
  if (cutIndex(shots, playheadUs, frameUs(project.settings.fps)) <= 0)
    disable.join = "请将播放头移至剪切点";
  if (marks.startUs == null && marks.endUs == null)
    disable["play-marked"] = disable["mark-clear"] = "尚未设置标记";
  if (marks.startUs == null || marks.endUs == null) disable.ripple = "请先标记入点和出点";
  const list: PaletteCommand[] = [];
  const group = (group: string, ...rows: Row[]) => {
    for (const [command, label, icon, aliases, keys] of rows)
      list.push({ command, label, icon, aliases, keys, group, disabled: disable[command] });
  };
  group(
    "常用",
    ["search-shots", "查找分镜", Search, "搜索 镜头 台词 search find", "⌘F"],
    ["import-board", "拆分分镜图", Grid2X2, "导入 拼图 分格 九宫格 故事板 board contact sheet"],
    ["manage-media", "素材管理", Images, "文件 离线 重新连接 relink media library"],
    ["timecode", "跳转时间码", Timer, "定位 时间 go timecode", "G"],
    ["review-note", "添加审片批注", BookmarkPlus, "评论 标记 review comment note", "N"],
    [
      "export-video",
      desktop ? "导出 MP4" : "导出 WebM 或 MP4",
      Share,
      "渲染 出片检查 视频 export render H.264 AAC",
      "⌘E",
    ],
    ["qc-panel", "成片质检", Scan, "质检 检查 黑场 离线 字幕 qc inspect"],
  );
  group(
    "工程",
    ["project-menu", "工程管理", Menu, "草稿 恢复 项目 project recovery"],
    ["project-new", "新建空白工程", FilePlus2, "创建 项目 new", macDesktop() ? "⌘N" : undefined],
    ["project-open", "打开工程", FolderOpen, "载入 项目 压缩包 zip open", "⌘O"],
    ["project-save", "保存工程", Save, "项目 备份 下载 save zip", "⌘S"],
    [
      "project-save-as",
      desktop ? "工程另存为" : "下载工程副本",
      Copy,
      "保存 项目 副本 save as zip",
      "⇧⌘S",
    ],
    [
      "episode-cuts",
      "管理剪辑版本",
      GalleryHorizontal,
      "剪辑方案 快照 历史 备选 剪辑稿 cut version snapshot",
    ],
    ["episode-template", "剧集模板", FilePlus2, "模板 画幅 帧率 分集 template"],
    ["rename-shots", "批量整理镜号", ListVideo, "镜号 重命名 场次 S01 EP01 rename"],
    ["project-tide", "试剪《晚潮》", Film, "样片 示例 海岸 火车 late tide sample"],
    ["project-example", "试剪《末班车》", Film, "样片 示例 动画 last train example"],
  );
  if (desktop) group("工程", ["archive-project", "打包工程", Archive, "归档 交接 文件夹 archive"]);
  group(
    "导入",
    ["add-picture", "添加画面版本", ImagePlus, "导入 素材 视频 图片 picture video image"],
    ["add-voice", "添加配音版本", AudioLines, "导入 音频 人声 voice audio"],
    ["add-music", "添加配乐", Music, "导入 音乐 背景音 bgm music"],
    ["import-script", "批量导入分镜", FileSpreadsheet, "脚本 台词 剧本 表格 粘贴 script csv"],
    ["media-sources", "素材来源", FolderOpen, "本地导入 扩展接口 provider local"],
  );
  if (desktop) group("导入", ["import-folders", "从文件夹批量导入", FolderPlus, "批量匹配 folders"]);
  group(
    "剪辑",
    ["undo", "撤销" + (undo ?? ""), Undo2, "返回 undo", "⌘Z"],
    ["redo", "重做" + (redo ?? ""), Redo2, "恢复 redo", "⇧⌘Z"],
    ["split", "分割镜头", Scissors, "切开 切割 切一刀 split blade", "⌘B"],
    ["join", "合并连续片段", Link2, "拼接 还原剪切点 join merge", "⇧⌘B"],
    ["trim", "精修剪切点", Columns2, "双画面 滚动 滑移 trim roll slip", "T"],
    ["trim-start", "裁掉播放头之前的画面", Crop, "修剪 入点 开头 trim start", "Q"],
    ["trim-end", "裁掉播放头之后的画面", Crop, "修剪 出点 结尾 trim end", "W"],
    ["duplicate", "复制所选镜头", Copy, "拷贝 duplicate copy", "⌘D"],
    ["remove", "删除所选镜头", Trash2, "移除 delete", "Delete"],
    ["ripple", "波纹删除区间", Trash2, "移除 标记 ripple delete", "⇧Delete"],
  );
  group(
    "镜头",
    ["locate-shot", "在列表中定位当前镜头", LocateFixed, "分镜 locate reveal"],
    ["picture", "查看画面版本", Video, "选片 检查器 picture take"],
    ["voice", "查看配音版本", Volume2, "人声 检查器 voice takes"],
    ["script", "编辑镜头说明与台词", FileText, "台词 脚本 画面 描述 script"],
    ["compare", "对比画面版本", Columns2, "选片 双画面 版本对比 对照 ab compare"],
    ["source", "预览当前版本原片", Play, "查看源素材 查看原片 source"],
    ["note", "编辑版本备注", NotebookPen, "版本笔记 note"],
    ["review-list", "查看审片批注", MessageSquareText, "审片列表 评论 反馈 review comments"],
    ["transcript", "查看台词与字幕", Languages, "文本编辑 字幕列表 transcript subtitles"],
  );
  selected?.picture_takes.slice(0, takeKeys.length).forEach((take, index) => {
    const key = takeKeys[index];
    const command = pictureCommand(key)!;
    if (take.id === selected.active_picture_id) disable[command] = "正在使用";
    group("画面版本", [
      command,
      "选用「" + (take.label.trim() || "画面 " + key) + "」",
      Video,
      "切换版本 version picture take " + key,
      key,
    ]);
  });
  group(
    "播放",
    ["play", "播放或暂停", Play, "开始 空格 space play pause", "空格"],
    ["rewind", "倒放", SkipBack, "反向 播放 rewind", "J"],
    ["pause", "暂停", CirclePause, "停止 pause stop", "K"],
    ["forward", "正向播放", SkipForward, "加速 快进 forward", "L"],
    ["previous-shot", "上一个镜头", ChevronFirst, "上一镜 previous", "←"],
    ["next-shot", "下一个镜头", ChevronLast, "下一镜 next", "→"],
    ["previous-frame", "上一帧", StepBack, "逐帧 previous frame", ","],
    ["next-frame", "下一帧", StepForward, "逐帧 next frame", "."],
    ["back-ten", "后退十帧", StepBack, "逐帧 10 frames", "⇧,"],
    ["skip-ten", "前进十帧", StepForward, "逐帧 10 frames", "⇧."],
    ["go-start", "跳到片头", SkipBack, "开头 start", "Home"],
    ["go-end", "跳到片尾", SkipForward, "结尾 end", "End"],
    ["mark-in", "设置入点", ChevronFirst, "标记区间 mark in", "I"],
    ["mark-out", "设置出点", ChevronLast, "标记区间 mark out", "O"],
    ["mark-clear", "清除入点与出点", X, "取消 标记区间 clear marks", "⌥X"],
    ["play-marked", "循环播放标记区间", Repeat, "循环选段 loop range", "⇧空格"],
    ["context-loop", "切换接戏循环", Repeat, "循环预览 context loop"],
  );
  group(
    "监视器",
    ["cinema", "切换专注预览", Maximize, "大屏 全屏 影院 cinema fullscreen", "F"],
    ["guides", "切换安全参考框", Scan, "安全线 辅助线 guides"],
    ["grid", "切换构图网格", Grid3X3, "三分线 九宫格 grid"],
    ["captions", "切换字幕预览", Captions, "显示 隐藏 台词 captions subtitles"],
    ["mixer", "打开监听混音器", SlidersHorizontal, "调音台 音量 配音 配乐 静音 mixer"],
    [
      "export-still",
      "导出当前帧 PNG",
      ImageDown,
      "截图 静帧 定格 保存图片 画面 原片 无字幕 export still frame snapshot",
    ],
  );
  if (canCopyPng())
    group("监视器", [
      "copy-still",
      "复制当前帧",
      Copy,
      "拷贝 定格 复制画面 复制图片 剪贴板 copy still frame clipboard",
    ]);
  if (desktop)
    group(
      "监视器",
      ["original-preview", "使用原片预览", Film, "原始素材 original"],
      ["proxy-preview", "生成轻量预览", AppWindow, "代理 代理文件 proxy"],
    );
  group(
    "时间线",
    ["zoom-in", "放大时间线", Plus, "缩放 zoom in", "+"],
    ["zoom-out", "缩小时间线", Minus, "缩放 zoom out", "−"],
    ["zoom-fit", "缩放至完整时间线", Maximize, "适应窗口 fit zoom", "\\"],
    ["snap", "切换吸附", Magnet, "对齐 磁吸 snap", "S"],
  );
  group(
    "工作区",
    ["workspace-cut", "剪辑工作区", PanelsTopLeft, "剪辑台 edit", "⇧1"],
    ["workspace-select", "选片工作区", GalleryHorizontal, "选择版本 select", "⇧2"],
    ["workspace-review", "审片工作区", MessageSquareText, "审阅 review", "⇧3"],
    [
      "toggle-sidebar",
      (layout.geometry.sidebar.visible ? "隐藏" : "显示") + "分镜列表",
      PanelLeft,
      "侧栏 左侧 sidebar",
      "⌥⌘1",
    ],
    [
      "toggle-inspector",
      (layout.geometry.inspector.visible ? "隐藏" : "显示") + "检查器",
      PanelRight,
      "右侧 版本 inspector",
      "⌥⌘2",
    ],
    [
      "toggle-timeline",
      (layout.geometry.timeline.visible ? "隐藏" : "显示") + "时间线",
      PanelBottom,
      "面板 时间轴 timeline",
      "⌥⌘3",
    ],
    ["workspace-reset", "还原工作区布局", SquareDashed, "重置 默认 reset", "⌥⌘0"],
    ["palette", "命令搜索", Search, "命令面板 command palette", "⌘K"],
    ["shortcuts", "查看键盘快捷键", ListFilter, "帮助 快捷键 键位 keyboard shortcuts help", "?"],
  );
  group(
    "导出",
    ["export-srt", "导出字幕 SRT", Subtitles, "保存 下载 字幕文件 captions subtitles"],
    ["export-csv", "导出分镜表 CSV", ListVideo, "保存 下载 表格 shot list"],
    ["export-board", "导出分镜图 PNG", Grid2X2, "拼图 画面 联络表 故事板 contact sheet storyboard"],
  );
  if (desktop)
    group(
      "导出",
      ["export-fcpxml", "导出 FCPXML", Film, "Final Cut Pro 达芬奇 davinci"],
      ["export-jianying", "导出剪映草稿", Scissors, "剪映 jianying capcut"],
    );
  return list;
}
