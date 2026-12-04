---
name: Fast-live-Translate Design System
version: "1.0.0"
description: Low-saturation atmospheric slate-teal workspace and translucent subtitle overlay design system for Fast-live-Translate.
tokens:
  colors:
    bg.canvas: "#eef2f4"
    bg.layer: "#e4eaee"
    bg.surface: "#f3f6f8"
    bg.surface_elevated: "#f6f8fa"
    bg.overlay: "rgba(26, 34, 40, 0.78)"
    border.subtle: "#cbd5dc"
    border.strong: "#9aaab6"
    text.primary: "#1e272e"
    text.secondary: "#485662"
    text.on_accent: "#f3f6f8"
    text.on_overlay: "#eef3f6"
    accent.primary: "#266163"
    accent.primary_hover: "#1e4e50"
    accent.soft: "#d9e6e7"
    status.recording: "#934a34"
    status.recording_hover: "#793b28"
    status.success: "#2e644c"
    focus.ring: "#266163"
  typography:
    fontFamily.display: "'Noto Serif SC', serif"
    fontFamily.body: "'Noto Sans SC', sans-serif"
    fontSize.title: "1.375rem"
    fontSize.body: "0.9375rem"
    fontSize.compact: "0.875rem"
    fontSize.subtitle: "1.5rem"
  spacing:
    unit: "4px"
    gutter: "16px"
    panel_padding: "20px"
    touch_min: "48px"
  shapes:
    radius.control: "10px"
    radius.panel: "16px"
    radius.overlay: "14px"
  elevation:
    panel: "0 14px 36px rgba(30, 39, 46, 0.14)"
    overlay: "0 10px 28px rgba(18, 25, 31, 0.28)"
  motion:
    duration.fast: "160ms"
    duration.panel: "220ms"
    easing.standard: "cubic-bezier(0.22, 1, 0.36, 1)"
---

# Fast-live-Translate Design System

## Overview

Fast-live-Translate 采用低饱和冷雾青灰与多层次几何渐变背景，为主控工作区与透明悬浮字幕小窗提供清晰、克制、高可读性的实时听译交互界面。

## Colors

```yaml
colors:
  canvas: "#eef2f4"
  layer: "#e4eaee"
  surface: "#f3f6f8"
  surface_elevated: "#f6f8fa"
  overlay_glass: "rgba(26, 34, 40, 0.78)"
  border_subtle: "#cbd5dc"
  border_strong: "#9aaab6"
  text_primary: "#1e272e"
  text_secondary: "#485662"
  text_on_accent: "#f3f6f8"
  text_on_overlay: "#eef3f6"
  accent_primary: "#266163"
  accent_primary_hover: "#1e4e50"
  status_recording: "#934a34"
  status_recording_hover: "#793b28"
```

- 禁止使用纯黑（`#000000`）、纯白（`#ffffff`）、纯紫黑或纯米黄。
- 主文本 `#1e272e` 与背景 `#eef2f4` / `#f3f6f8` 对比度超过 12:1；次级文本 `#485662` 与背景对比度超过 6.5:1；主强调按钮 `#266163` 配 `#f3f6f8` 对比度超过 6.5:1；停止警示按钮 `#934a34` 配 `#f3f6f8` 对比度超过 5.8:1。

## Typography

```yaml
typography:
  display_family: "'Noto Serif SC', serif"
  body_family: "'Noto Sans SC', sans-serif"
  scale:
    title: "1.375rem"
    body: "0.9375rem"
    compact: "0.875rem"
    overlay_subtitle: "clamp(1.125rem, 1rem + 1vw, 2rem)"
  numeric: "tabular-nums"
```

- 全局仅使用 **Noto Serif SC（思源宋体）** 与 **Noto Sans SC（思源黑体）** 两个字体族。
- 正文区域严格限定三档字号，不得出现小于 `13px`（`0.8125rem`）的文本。

## Layout

- 采用单工作区直达布局，不使用分页式多标签导航。
- 顶部主控条、中间核心参数与开关条、底部实时字幕记录区三段纵向贯通；基于 CSS `@container` 查询自适应桌面宽屏与 `390x844` 窄视口，零横向溢出。

## Elevation & Depth

- 主工作区通过多几何低饱和渐变背景与 `1px` 细描边分隔层次，不使用系统默认阴影卡片堆叠。
- 弹出式配置面板位于浏览器原生顶层（`<dialog closedby="any">`），带柔和背景模糊与深灰冷调投影。

## Shapes

- 控件与输入框圆角 `10px`；弹出式面板圆角 `16px`；悬浮字幕窗圆角 `14px`。
- 所有可点击按钮、下拉选择框及开关容器最小命中尺寸不小于 `48x48` CSS px。

## Motion & Micro-interaction

```yaml
motion:
  fast_duration: "160ms"
  panel_duration: "220ms"
  easing: "cubic-bezier(0.22, 1, 0.36, 1)"
```

- 顶层 `<dialog>` 使用 `@starting-style`、`overlay` 与独立 `transition-behavior: allow-discrete` 实现进退场过渡。
- 严格遵循 `@media (prefers-reduced-motion: reduce)`，减弱或关闭位移动效。

## Voice & Content Strategy

- 界面文本仅保留功能标题、控件标签、状态值和实时字幕内容。
- 严禁在界面中添加未经用户要求的小字说明、操作指引、副标题、系统日志摘要或口号文案。

## Components

- **Primary Action Button**：深矿青 `#266163`（进行中切换为赤陶棕 `#934a34`），最小高度 `48px`。
- **Native Switch Control**：基于 `<input type="checkbox" switch>` 与关联 `<label>`，聚焦环 `3px solid #266163`。
- **Top-Layer Popover Dialog**：定制 `<dialog closedby="any">` 承载“悬浮窗样式”、“术语库”与“引擎配置”。
- **Translucent Subtitle Overlay**：无边框透明窗口，深烟墨半透明底座搭配雾白高对比字幕。

## Do's and Don'ts

- **Do**：保持所有交互元素满足 `48x48` CSS px 触控目标与可见 `:focus-visible` 轮廓。
- **Do**：严格控制两个字体族与三档正文字号，数字开启 `tabular-nums`。
- **Don't**：不要添加未要求的小字解释、装饰徽章或分页式导航栏。
- **Don't**：不要使用纯白 `#ffffff`、纯黑 `#000000` 或 `transition: all`。
