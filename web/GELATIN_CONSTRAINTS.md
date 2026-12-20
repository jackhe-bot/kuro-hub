# Kuro Hub Gelatin UI 框架层约束规范

本文件是所有前端视图并行重写时必须严格遵守的**框架级硬约束**，配合 `web/scripts/check-constraints.mjs` 自动校验。

## 1. 布局与页面骨架约束（强制使用 `@/components/page-kit`）
- **扁平常规布局分割优先，不靠卡片套娃浪费空间**：应用主工作区采用铺满无外边距的 `Sidebar` + `1px hairline` 分隔线布局；页面采用全宽流式 `<PageFrame>`（不强加多余的居中白边）。
- 页头统一使用 `<PageHeader title description badge actions />`（底部 1px 分隔线收口）。
- 顶部指标统一使用 `<KpiStrip>` + `<KpiCard>`（紧凑的一体化 `divide-x` 指标条，而非 4 个独立大圆角阴影卡片）。
- 搜索与筛选栏统一使用 `<ToolbarBar left right />`。
- 内容区块统一使用扁平的 `<SectionCard>`（标题底部分隔线 + 内容直铺，不再在表格/列表外层包一层带阴影的大卡片）；仅对独立交互实体项或弹窗使用 `<Card>` / `<Dialog>`。空态统一 `<EmptyBlock>`；加载态统一 `<LoadingGrid>`；高危确认统一 `<ConfirmDialog>`；状态标签统一 `<StatusPill>`。

## 2. 组件复用约束（强制使用 `@/components/ui`）
- 所有按钮、输入框、文本域、下拉选择、开关、标签页、弹窗、抽屉、表格、徽章、进度条、分隔线、折叠面板必须从 `@/components/ui`（即官方 `@gelatin-ui/*` 源码组件）导入。
- 禁止在 `web/src/views/*.tsx` 中手写裸 `<input>`（`<input type="file">` 需标 `data-raw-control`）、裸 `<select>`、裸 `<textarea>`、裸 `<table>`。
- 图标统一使用 `@phosphor-icons/react`（次选 `lucide-react`），禁止写 emoji 充当导航/按钮图标。

## 3. 视觉与双主题约束（彻底去玻璃化）
- 严禁使用 `backdrop-blur`、全页壁纸 `bg-xiaohei-day/night`、旧 `ios-glass` 类名或 `!important`（首页罗小黑吉祥物与随手记隐私封面插图作为独立内容视觉元素保留）。
- 所有表面、边框、文字必须使用 Gelatin OKLCH 语义色：`bg-background`、`bg-card`、`bg-muted`、`bg-popover`、`bg-sidebar`、`border-border`、`text-foreground`、`text-muted-foreground`。
- 禁止写死浅色背景（如 `bg-white`、`#ffffff`、`#f5f5f5`），确保浅色与深色模式对比度均清晰克制。
- 避免「框里套框」：卡片内直接用排版、留白和 `<Separator />` 分层，不要无意义嵌套 3 层带边框卡片。

## 4. 并行开发文件边界约束
- 每个视图独占一个文件 `web/src/views/<Name>View.tsx`，导出命名组件 `export function <Name>View()`。
- 子代理禁止修改 `App.tsx`、`app-shell.tsx`、`app-context.tsx`、`ui.ts`、`page-kit.tsx` 及其他视图文件，由主协调器统一路由挂载与联编验收。
- 接口只通过 `@/lib/api` 调用，严格匹配已提取的后端路由契约，不得猜测不存在的接口。
