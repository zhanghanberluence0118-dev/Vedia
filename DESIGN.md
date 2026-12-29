---
version: alpha
name: Vedia
description: 桌面短剧剪辑台。画面居中，精确定位，保持连续编辑。
colors:
  primary: "#efeff0"
  on-primary: "#161618"
  primary-hover: "#ffffff"
  background: "#09090a"
  on-background: "#f5f5f6"
  surface: "#111113"
  on-surface: "#f5f5f6"
  surface-container: "#171719"
  surface-container-high: "#1e1e21"
  control: "#2b2b2f"
  secondary: "#babac0"
  muted: "#93939c"
  line: "rgb(255 255 255 / 11%)"
  hairline: "rgb(255 255 255 / 6%)"
  matte: "#000000"
  playhead: "#ff9468"
  focus: "#c0d5f5"
  error: "#ff8178"
  warning: "#f3bd78"
  success: "#79c7a0"
  mark: "#f8f8fa"
typography:
  title:
    fontFamily: -apple-system, BlinkMacSystemFont, Inter, PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif
    fontSize: 15px
    fontWeight: 600
    lineHeight: 21px
  body:
    fontFamily: -apple-system, BlinkMacSystemFont, Inter, PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.46
  label:
    fontFamily: -apple-system, BlinkMacSystemFont, Inter, PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
  dialogue:
    fontFamily: -apple-system, BlinkMacSystemFont, Inter, PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif
    fontSize: 14px
    fontWeight: 400
    lineHeight: 21px
  time:
    fontFamily: SFMono-Regular, ui-monospace, Menlo, Consolas, monospace
    fontSize: 12px
    fontWeight: 500
    lineHeight: 18px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  xxl: 24px
rounded:
  field: 8px
  popover: 14px
  sheet: 18px
motion:
  state-change:
    duration: 125ms
    timingFunction: cubic-bezier(0.22, 0.75, 0.2, 1)
  surface-enter:
    duration: 210ms
    timingFunction: cubic-bezier(0.22, 0.75, 0.2, 1)
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.field}"
    height: 30px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.control}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label}"
    rounded: "{rounded.field}"
    height: 30px
  icon-button:
    textColor: "{colors.secondary}"
    size: 30px
    rounded: "{rounded.field}"
  sheet:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.sheet}"
    padding: "{spacing.xl}"
  timecode:
    textColor: "{colors.on-surface}"
    typography: "{typography.time}"
  project-mark:
    backgroundColor: "{colors.background}"
    textColor: "{colors.mark}"
    size: 27px
  toolbar:
    backgroundColor: "{colors.background}"
    textColor: "{colors.secondary}"
    height: 64px
  inspector:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
  inspector-current:
    backgroundColor: "{colors.surface-container}"
    textColor: "{colors.on-surface}"
  metadata:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
  divider:
    backgroundColor: "{colors.line}"
    width: 1px
  row-divider:
    backgroundColor: "{colors.hairline}"
    height: 1px
  playhead:
    backgroundColor: "{colors.playhead}"
    width: 1.5px
  focus-ring:
    backgroundColor: "{colors.focus}"
    width: 2px
  notice-warning:
    backgroundColor: "{colors.surface-container-high}"
    textColor: "{colors.warning}"
  notice-error:
    backgroundColor: "{colors.surface-container-high}"
    textColor: "{colors.error}"
  notice-success:
    backgroundColor: "{colors.surface-container-high}"
    textColor: "{colors.success}"
  monitor:
    backgroundColor: "{colors.matte}"
    textColor: "{colors.primary-hover}"
---

# Vedia

## Overview

第一眼能找到画面，第二眼能分辨当前镜头和候选版本，伸手就能播放、切换、撤销。界面为这个顺序让出空间。黑色工作台保持安静，画面的色彩来自创作者自己的素材。

[单色标记](src/assets/mark.svg)由一块圆角画幅切去一道弧形缺口。切口从上缘进入，偏向左下，在右上角收尖，空白里留下 V。它只有一条闭合轮廓。工具栏只放单标，工程面板可搭配[轮廓字标](src/assets/wordmark.svg)。仅[应用图标](src/assets/vedia.svg)带外壳和高光。小尺寸先检查切口是否通透，再调光学大小。保留原比例，无需加描边、播放三角或字母。

## Colors

用画布黑承载整个窗口。底板、当前位置、浮层、控件依次抬亮一级。监视器的黑边保持纯黑，素材内部不受界面配色影响。禁用和次要信息分开处理，文件名、时长、错误原因始终可读。

白色实心按钮指向当前最重要的动作。暖橙色保留给播放头，淡蓝轮廓标出键盘焦点。风险、错误和完成状态都配文字或图标。对比度提高时加强边界和次级文字。在浅背景外部使用单标时反转为深墨色。

## Typography

界面跟随操作系统。中文优先采用苹方等本地字体，拉丁字符可回退到随应用分发的 Inter。镜头名比文件属性突出一级。台词需要逐字核对，字号略大于常规控件。时间码用等宽数字并固定小数位，播放中相邻按钮保持位置。

长标题允许截断并提供完整值。路径、错误内容和校对文本允许换行、选择和复制。新面板先用真实中文片名、两位以上镜号、混合中英文路径试排。

## Layout

以 4 像素为节奏。紧邻的图标和文字间距 4 至 8 像素，同组控件间距 8 至 12 像素，不同操作组留 16 至 24 像素。面板用共同边线对齐。一个区域内，列表靠排版和细分隔线区分行。

| 工作区 | 首要操作 | 默认可见区域 |
| --- | --- | --- |
| 剪辑 | 找到切点、排列镜头 | 左侧分镜、画面、右侧检查器、底部时间线 |
| 选片 | 在同一位置比较多个版本 | 画面、候选版本、底部镜头条 |
| 审片 | 连续观看、记录需要补拍的位置 | 画面和时间线，按需打开批注 |

宽度低于 980 像素时分镜列表改为抽屉，低于 720 像素时检查器也改为抽屉。低于 540 像素高度时，时间线可独立展开。抽屉一次展示一个，收起后焦点回到入口。记住每个工作区的面板状态。切换时保留当前帧和选择，调整窗口大小时保留查找与输入。

## Elevation & Depth

常驻面板采用实色。已选镜头的浅底和播放位置各有独立含义。只有覆盖在画面之上的小菜单、浮动工具需要背景模糊。降低透明度时改用实色。对话框用一层暗幕、一道细边和柔和阴影与内容分开。避免多个阴影叠加在同一条边上。

## Shapes

控件圆角 8 像素，浮层 14 像素，标准对话框 18 像素。图标使用统一笔画，图形在点击区内光学居中。裁剪把手和播放头保留精确的直边，命中范围可以比线条更宽。缩略图保持比例，节目监视器显示整个画幅。

## Motion & Micro-interaction

悬停和选中反馈用 125 毫秒。面板进入用 210 毫秒，移动幅度控制在 6 像素内。按键定位、拖动播放头、逐帧精修和音量变化即时生效。系统开启减少动态效果时关闭装饰性过渡。按住方向键重复移动时，最后一次输入决定停帧。

## Voice & Content Strategy

动作用短动词，涉及多镜头时说清范围和数量。让人知道当前选择将改变什么、是否能撤销。错误说明对象、原因和下一步，例如「找不到原片，请在素材管理中重新连接」。文件写完后再显示保存成功。将处理进度和失败信息放在发起操作的上下文中。

## Components

- **工程栏** 左端单标打开工程管理。中间切换工作区，右端集中查找、历史、面板与导出。收窄时先折叠低频操作。
- **检查器** 常用动作直接可见，批量操作放在同一区域的更多菜单。版本与台词按时间顺序组织，保留当前位置。
- **时间线** 画面轨优先显示真实画格。每条音轨就近调节。使用文字和形状区分选中、静音、离线和警告。
- **对话框** 标题点明任务，底部保留取消和确认。批量改动先对照，勾选跨页保留。工程变化后使旧确认失效。
- **键盘** 按平台展示组合键。Esc 优先退出最上层交互，中文输入法组词期间让输入法处理按键。焦点轮廓在选中行、滚动容器和高对比度模式下都应可见。

## Do's and Don'ts

- 用空工程、真实样片、上千镜头以及含离线素材的工程核对状态。检查 320、390、720、980、1100 和 1440 像素宽度下的实际按钮位置。
- 试过键盘操作、点击、拖动、撤销与取消，再判断一个控件是否完成。修改缩略图、字幕或选片布局时，同时检查竖屏和横屏。
- 避免用装饰渐变、长驻毛玻璃、整排彩色标签或大号标题挤占画面。播放头与选区需要独立辨认。
- 避免在样片、导出视频或用户素材上叠加品牌标记。保留作品自己的画幅、黑位和色彩。

实现见[基础样式](src/index.css)、[通用控件](src/styles/controls.css)和[工作区规则](src/lib/layout.ts)。交互参考 [Apple 布局](https://developer.apple.com/design/human-interface-guidelines/layout)、[macOS 设计](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos)、[Material 3 自适应布局](https://m3.material.io/foundations/layout/canonical-examples/overview)和 [Atlassian 间距](https://atlassian.design/foundations/spacing/)。工作区的低干扰界面参考 Antigravity。文件遵循 [DESIGN.md 规范](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)。
