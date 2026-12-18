# Vedia — AI 短剧导演组装台

> **剪映是精装修队，Vedia 是 AI 短剧的选材台与毛坯拼装台。**

专为 AI 短剧生产流设计的本地桌面工作台（**Tauri v2 + React + Rust**），解决传统剪辑软件在“分镜管理 + AI 抽卡多版本选片”上的核心痛点，并提供 **H.264 硬件加速直出** 与 **剪映草稿 / FCPXML 无缝精剪接力** 双出口。

## 核心特性

1. **零拷贝本地直读（告别上传与双倍硬盘占用）**
   * 通过 Tauri 原生文件选择器与 `asset://` 协议直接读取本地硬盘视频/音频，导入大文件毫秒级响应，不复制原片。
2. **分镜表批量导入**
   * 直接粘贴飞书文档 / Excel / Markdown 分镜表，一键生成整集的 `集 → 场 → 镜头` 骨架与台词。
3. **抽卡多版本池 + 接戏连播 (±1s)**
   * 每个镜头独立管理 `v1 / v2 / v3...` 抽卡版本，支持星标候选与标记淘汰。
   * 开启「切版本接戏连播」后，切换版本（或按数字键 `1~9`）自动从上一镜末尾 1 秒播到下一镜开头 1 秒，瞬间检查接戏流畅度。
4. **极简粗剪与单段音量**
   * 主画面轨（带封面缩略图）+ 配音轨 + BGM 轨 + 台词字幕轨，支持头尾裁剪与单段音量独立调节。
5. **三路交付闭环**
   * **导出 MP4**：Mac 优先调用 Apple `h264_videotoolbox` 硬件加速编码（兜底 `libx264`），附带 `.srt` 字幕。
   * **导出剪映草稿**：一键生成 `draft_content.json` + `draft_meta_info.json`，打开剪映直接继续精修特效/调色/花字。
   * **导出 FCPXML (v1.10)**：无缝导入 DaVinci Resolve / Final Cut Pro / Premiere Pro。

## 云端自动打包（本机无需安装任何开发工具）

仓库内置 `.github/workflows/build-macos.yml`。每次推送到 `main` 或 `refactor/**` 分支，GitHub Actions 会在云端 macOS 自动内置静态 `ffmpeg/ffprobe` 并打包 `Vedia-*.dmg`，前往 GitHub 仓库的 **Actions → Build Vedia macOS App (.dmg) → Artifacts** 下载即可双击安装。
