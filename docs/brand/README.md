# Vedia 标记

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="vedia-paper.svg">
  <img src="vedia-ink.svg" alt="Vedia" width="260">
</picture>

一帧画面，一道剪口。V 留在切口的空白中。工作台左上角只用单标，工程菜单和文档可加字标。标记不进入导出的作品。

| 用途 | 文件 |
| --- | --- |
| 编辑台 | [单标](../../src/assets/mark.svg) · [字标](../../src/assets/wordmark.svg) |
| 横排署名 | [深色背景用白标](vedia-paper.svg) · [浅色背景用黑标](vedia-ink.svg) |
| 浏览器 | [自适应标签图标](../../src/assets/favicon.svg) · [32 像素备用图标](../../src-tauri/icons/32x32.png) · [主屏幕图标](../../src/assets/touch-icon.png) |
| 桌面应用 | [应用图标母版](../../src/assets/vedia.svg) · [macOS](../../src-tauri/icons/icon.icns) · [Windows](../../src-tauri/icons/icon.ico) |

字标已转为轮廓，可以直接缩放。请保留原始比例和剪口。桌面图标有高光和外壳，主屏幕图标由系统裁切圆角。具体应用可参考[设计准则](../../DESIGN.md)。

## 更新图标

在仓库根目录安装依赖后，调整 `src/assets/mark.svg` 的单一路径或 `src/assets/wordmark.svg` 的字形。运行以下命令生成图标、检查衍生文件并在浏览器中核对小尺寸轮廓。

```sh
npm run build:identity
npm run build:identity -- --check
npm test -- tests/identity.spec.ts
```

只改外壳时可编辑 `src/assets/vedia.svg` 中的外框或光照，再运行相同命令。生成器会同步中间的单标。离线构建使用相同文件，`npm run test:example` 会检查三种网页图标是否完整嵌入。
