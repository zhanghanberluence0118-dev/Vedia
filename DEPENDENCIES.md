# 依赖与许可证记录

这不是法律意见。Vedia 自己的许可证还没有选定。下面只记录第一阶段实际用到的依赖，方便以后核对。

没有从 Shotcut、Kdenlive、OpenShot 界面、Olive、LosslessCut、Flycut、OpenChatCut 或其他 GPL/AGPL 剪辑器复制代码。没有把 FFmpeg 源码放进仓库，也没有链接 libavcodec / libavformat。没有使用 ffmpeg.wasm。

## 直接依赖

| 组件 | 版本（见 Cargo.lock） | 许可证 |
|---|---|---|
| axum | 0.7.9 | MIT |
| chrono | 0.4.46 | MIT OR Apache-2.0 |
| serde / serde_json | 1.0.x | MIT OR Apache-2.0 |
| sha2 | 0.10.9 | MIT OR Apache-2.0 |
| tokio | 1.54.2 | MIT |
| tower / tower-http | 0.5.3 / 0.6.11 | MIT |
| uuid | 1.29.3 | Apache-2.0 OR MIT |
| http-body-util（仅测试） | 0.1.5 | MIT |

## 传递依赖

`Cargo.lock` 里解析到的 crate 许可证是 MIT、Apache-2.0、BSD-3-Clause、BSL-1.0、Unlicense、Unicode-3.0，以及它们的 OR/AND 组合。没有 GPL 或 AGPL crate。

`r-efi` 的许可证文本是 `MIT OR Apache-2.0 OR LGPL-2.1-or-later`。这是可选许可，本项目按 MIT OR Apache-2.0 使用，不选择 LGPL。

`encoding_rs` 是 `(Apache-2.0 OR MIT) AND BSD-3-Clause`。`matchit` 是 `MIT AND BSD-3-Clause`。

## FFmpeg

FFmpeg 和 ffprobe 是用户机器上的外部可执行文件。Vedia 用参数数组启动它们，不经过 shell。

- 不随仓库分发 FFmpeg 二进制或源码。
- 默认导出视频编码器是内置的 `mpeg4`（MPEG-4 Part 2），音频是内置 `aac`。
- 默认不使用 `libx264`。只有设置了环境变量 `VEDIA_VIDEO_ENCODER` 才会把别的编码器名字传给本机的 ffmpeg。
- 预览代理在检测到 `libvpx-vp9` 或 `libvpx` 时生成 WebM，只给界面播放，导出仍读原始文件。
- 系统自带的 FFmpeg 经常是 `--enable-gpl` 构建。界面会显示探测到的版本和这个标记。进程边界不等于已经完成 GPL 合规分发；如果以后要把某个 FFmpeg 构建放进安装包，必须单独处理那个构建自己的许可证，并避免 `--enable-nonfree`。

本机验证时使用的是发行版 FFmpeg 6.1.1（Ubuntu），配置里包含 `--enable-gpl` 和 `--enable-libx264`。测试和默认导出路径没有把 `libx264` 传给 ffmpeg。
