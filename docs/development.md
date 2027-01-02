# 开发指南

[返回 README](../README.md)

本文介绍 WuPage 的设计思路、代码组织，以及从本地构建到验证改动的开发流程。

## 设计思路

- **阅读场景与翻译能力分离。** 网页、PDF、图片和字幕各自负责内容提取与显示，文本翻译共用后台的服务适配、调度和缓存，避免为每个场景重复实现请求逻辑。
- **保留原始内容，支持撤销。** 网页译文跟随原有文档结构，恢复原文时还原节点；显示模式切换优先复用译文。网站适配依据稳定的结构或协议，并验证原文恢复与动态更新。
- **异步任务有明确归属。** 页面、嵌入文档和视频会话分别管理任务生命周期。停止、导航或配置变化后取消旧任务，结果返回时再次检查所属会话，避免过期译文覆盖当前内容。
- **按需使用本地资源。** OCR 和本地翻译通过独立运行环境执行，计算与缓存有资源边界。执行代码随扩展打包，模型和可选 PDF 字体由用户安装并校验，普通构建无需下载这些数据。
- **收敛浏览器差异。** Chrome、Edge 和 Firefox 共用业务源码，通过构建配置和运行环境适配处理 Manifest、后台及本地推理的差异。

## 项目架构

扩展由网页内的内容脚本、独立扩展页面和后台协调层组成，通过浏览器消息通信。后台统一处理配置、翻译服务请求与本地运行环境的调用。

```mermaid
flowchart LR
    UI[弹窗与设置页] -->|配置与操作| BG[后台协调层]
    PAGE[网页内容脚本] <-->|消息| BG
    PDF[PDF 工作区] <-->|消息| BG
    BG --> TRANSLATE[翻译调度与服务适配]
    TRANSLATE --> ONLINE[在线服务]
    TRANSLATE --> LOCAL[本地翻译运行时]
    BG --> OCR[本地 OCR 运行时]
    TRANSLATE <--> CACHE[翻译缓存]
```

| 位置 | 职责 |
| --- | --- |
| `src/background/` | 消息处理、跨文档会话、翻译调度、服务商适配与缓存 |
| `src/content/` | 网页内容采集、译文渲染、页面交互与文档生命周期 |
| `src/popup/`、`src/options/` | 扩展弹窗、设置表单与配置草稿 |
| `src/vocabulary/` | 单词本页面、统一列表、搜索与收藏管理 |
| `src/pdf/` | PDF 解析、布局、阅读、编辑与导出 |
| `src/video/` | 字幕解析、播放器适配与页面桥接；网页内的播放器会话位于 `src/content/` |
| `src/ocr/`、`src/local/`、`src/dictionary/` | OCR、本地翻译和词典的专用运行逻辑 |
| `src/shared/` | 消息类型、默认配置、设置规范化及共享界面工具 |
| `public/_locales/` | 英文和简体中文的界面文案，由浏览器按界面语言选择 |
| `public/`、`vendor/` | 随包分发的静态资源、运行库和来源许可 |
| `build/`、`vite.config.ts` | Manifest 转换、构建入口与运行库准备 |
| `tests/`、`scripts/` | 单元与 DOM 测试、浏览器验证及开发工具 |
| `docs/` | 开发指南、专题分析与示例资料 |

主要入口是 `src/background/index.ts`、`src/content/index.ts`，以及根目录的 `popup.html`、`options.html`、`pdf.html`、`vocabulary.html`。消息协议在 `src/shared/types.ts`，默认配置与旧设置兼容分别由 `defaults.ts`、`settings.ts` 管理。

### 模块边界

入口负责挂载界面、注册浏览器事件和连接各功能。其他模块通过函数、类型和回调协作，避免导入会执行初始化的入口。扩展页面和内容脚本通过消息调用后台。`shared/` 只依赖通用代码，跨页面使用的 PDF 启动逻辑位于 `shared/pdf-launch.ts`，需要语言模型目录的状态提示位于 `local/notice.ts`。

| 修改目标 | 负责模块 |
| --- | --- |
| 后台消息与设置 | `background/messages.ts` 分派请求并检查发送方。`settings-requests.ts` 在读取与保存设置时核对 OCR 配置和模型状态。 |
| 翻译请求 | `background/translation.ts` 处理术语、缓存命中和结果顺序。`translation-cache.ts` 管理缓存键、读写及失效。`translation-batches.ts` 负责分批和拆批重试，`translation-scheduler.ts` 管理并发、优先级、排队取消及调试记录，`provider-input.ts` 处理上下文和受保护文本。 |
| 网页原文 | `content/text-eligibility.ts` 判定可翻译内容，`text-blocks.ts` 判断布局边界，`text-grouping.ts` 分组，`readable-block.ts` 提取正文并保护公式、引用和换行。`paragraph-target.ts` 定位用户点选的段落。 |
| 网页译文 | `content/dom.ts` 维护原文、译文与段落的绑定，负责失效检查和恢复。`translation-placement.ts` 决定插入位置，`translation-appearance.ts` 管理配色与换行，`translation-placeholders.ts` 管理等待占位。 |
| 悬浮球 | `content/floating.ts` 管理交互和状态。`floating-menu.ts` 创建菜单，`floating-position.ts` 管理定位与吸附，`debug-panel.ts` 独立处理调试面板。 |
| 服务设置 | `options/provider-fields.ts` 根据服务配置生成表单，`provider-draft.ts` 读取表单草稿并创建自定义服务。保存、切换和测试由 `options/index.ts` 协调。 |
| PDF 阅读器 | `pdf/page-extraction.ts` 解析页面，`page-view.ts` 创建页面与原文层，`scheduling.ts` 调度预览，`translation-layer.ts` 绘制译文，`text-fit.ts` 测量字号与溢出，`editor.ts` 处理编辑。文档切换、翻译会话和下载由 `pdf/index.ts` 协调。 |

`tests/module-boundaries.test.ts` 检查静态运行时依赖，防止共享层依赖具体功能、前端直接引用后台实现、业务模块导入应用入口，以及模块循环初始化。Vitest 只扫描 `tests/`，单元测试不会触发扩展资源打包。浏览器验证前需单独构建。

### 功能与数据流

单词本数据模型和规范化位于 `src/shared/vocabulary.ts`，由 `src/background/vocabulary.ts` 统一校验并串行读写 `chrome.storage.local` 中的独立数据项；收藏按规范化词条去重，不记录语言元数据。不要将收藏写入扩展设置、翻译缓存或统计。单词本页面通过后台消息读取和修改数据，设置备份及清缓存不会触碰单词本。Chrome / Edge 与 Firefox 构建都包含 `vocabulary.html` 页面入口。

翻译区域的预置规则位于 `src/shared/element-exclusions.ts`，通过网站和 CSS 选择器复用内容排除逻辑。X 默认保留左侧导航、右侧新闻、趋势、推荐关注和页脚的原文，包含卡片内的关注按钮和更多入口；选择器使用 `data-testid` 或固定链接地址，不依赖界面语言或生成的类名。`elementExclusionDefaultsVersion` 标记新预置规则的迁移，按引入版本补充新增规则，保留同 ID 的修改与关闭状态、显式空列表及此前版本中删除的规则。配置备份保留此标记。`tests/element-exclusions*.test.ts` 和 `npm run test:element-exclusions`（Edge 加 `-- --edge`）验证配置、动态内容与实际扩展行为。

翻译区域的网站匹配由 `src/shared/region-site-pattern.ts` 处理：空值归一为 `*`，支持域名、路径与协议通配符，以及 `/pattern/`、`/pattern/i` 正则；保留自动翻译网站规则原有的匹配语义。正则通过 [RE2JS](https://github.com/le0pard/re2js) 执行，不启用前后查找和反向引用；限制表达式长度、编译程序大小和缓存数量。所有规则仅匹配 HTTP/HTTPS 文档，子框架按自己的地址匹配。通配符忽略查询与片段，正则搜索规范化后的完整 URL。`tests/region-site-pattern.test.ts` 验证兼容性、边界、错误表达式和回溯压力样本，配置备份测试验证正则转义往返保持一致。

新增界面文案时，在 `en/messages.json` 和 `zh_CN/messages.json` 中使用相同的消息键和占位符。静态页面用 `data-i18n` 标记可见文字，用 `data-i18n-aria-label` 等标记属性。动态控件调用 `src/shared/i18n.ts` 的 `t`，拼接 HTML 时使用会转义参数的 `htmlMessage`。翻译目标、网页原文和用户自定义名称独立于界面语言。

视频字幕布局编辑位于 `src/content/video-layout.ts`，由 `VideoView` 挂载；`src/shared/video.ts` 定义按主机名保存的 `siteLayouts`。水平中心、底边和宽度使用视频区域百分比，字号使用像素；窗口缩放只约束当前显示位置，不改写已保存布局。编辑使用独立的稳定预览，只有点击完成才经原有设置队列写入，不重启翻译。设置备份支持可选布局字段并兼容旧备份。使用 `tests/video-layout.test.ts`、`tests/video-subtitles-ui.test.ts`、`tests/settings-backup.test.ts` 和 `npm run test:video` 验证交互、保存和真实播放器布局。

PDF 的参考文献边界由 `src/pdf/document.ts` 按标题所属栏及上下位置识别，居中的附录标题也会结束该栏的文献保护。`src/pdf/paragraph-flow.ts` 在请求层连接相邻栏及相邻页之间的连续段落，原有物理区域仍用于排版、编辑和导出。跨页连接从前页最后一栏的正文末尾到后页第一栏的正文开头，排除页眉、页脚、图注和新章节边界，并修复断词连字符；模糊边界保留独立请求，另提供有界的相邻页原文上下文。合并时为各区域的公式、引用及格式标记重新分配独立编号；返回后先校验完整结构，再一次性恢复到各区域，避免残缺结果覆盖页面。

跨页段落由起始页拥有一个共享请求，后续页登记依赖。`src/pdf/translation-queue.ts` 根据请求涉及的任一页判断阅读优先级、取消和重试；注册依赖页不扩大普通段落的翻译范围，翻页及导出复用已完成结果。独立标题、表格、参考文献及归属不明的区域不参与合并。修改此逻辑时运行 `tests/pdf-document.test.ts`、`tests/pdf-paragraph-flow.test.ts`、`tests/pdf-translation-queue.test.ts`、`tests/pdf-opening.test.ts` 和 `tests/pdf-download.test.ts`，再用真实多栏文档检查预览与导出。

PDF 预览优先绘制离阅读位置最近的一页。快速滚动时暂缓启动和拆除预览，已发出的请求可继续写入草稿。停稳后只排版最新结果，折返时复用仍在范围内的页面。离开预览范围的绘制任务在 PDF.js 下次让出执行权时取消。导出直接请求所需页面和最新译文。离屏时释放译文画布和编辑节点。`src/pdf/raster-cache.ts` 仅保留已完成的复杂页原文画布和无文字底图，复用时无需复制像素。离屏缓存按最近使用顺序淘汰，按 RGBA 像素估算每个文档最多保留 40 MiB。切换文档时清空，缩放比例或像素尺寸变化时重新绘制。

PDF.js 会为单词、空格和字形分别创建定位节点。密集页在 `src/pdf/page-view.ts` 中保留精确定位层供划词和查找使用，辅助功能树只暴露一份按原始顺序和换行拼接的文本。阅读文本与查找共用 `originalReadingText`，读屏内容保留原始字符，不做查找用的大小写、连字和连字符归一化。修改时运行 `tests/pdf-page-view.test.ts`、`tests/pdf-selection.test.ts` 和 `tests/pdf-search.test.ts`。在专用 Edge 环境中启用完整辅助功能，检查密集页原文在辅助功能树中只出现一次，验证鼠标拖选、查找高亮、翻译中连续滚动和折返。记录浏览器主进程响应时间及页面长任务，主进程出现阻塞时停止输入。

PDF 标注由 `src/pdf/annotations.ts` 读取和定位，坐标以旋转、裁切后的页面左上角为原点，缩放为 1。原文页读入标准 Highlight 和 Text 批注，`rendering.ts` 按批注 ID 跳过相应的绘制指令，避免删除后仍留在底图。译文标注按块 ID、文字和偏移重新定位。`annotation-view.ts` 只在已挂载的页面上绘制标注，与排版共用撤销历史。`annotation-export.ts` 将原文副本的标注反算回原页坐标，双语导出按左右分栏写入 PDF 批注。验证覆盖 `tests/pdf-annotations.test.ts` 和 `tests/pdf-annotation-view.test.ts`。手动检查多行拖选、划词入口、页面回收再显示、切换视图及下载后重新打开。

译文层按页面缩放比例复用取色结果。多行取色共用一次画布读取，临时像素超过 16 MiB 时按区域读取。完整译文在相同尺寸下重新显示时可以复用初次字号适配结果，手动编辑优先，每次挂载仍检查碰撞和溢出。修改测量逻辑时保留同一轮候选字号的批量写入和读取，避免逐段触发布局。相关回归测试见 `tests/pdf-scheduling.test.ts`、`tests/pdf-rendering.test.ts`、`tests/pdf-raster-cache.test.ts`、`tests/pdf-editor.test.ts` 和 `tests/pdf-translation-layer.test.ts`。

文本翻译先经过后台的缓存与批次调度，再进入服务适配层；返回值通过格式与受保护内容校验后交还调用方。网页 DOM 操作留在内容脚本，服务协议处理留在后台，公共配置和类型放入共享层。

`src/background/providers.ts` 是服务工厂。`providers/` 按在线翻译服务、LLM 和 HTTP 模板组织适配器，`provider-transport.ts` 统一管理超时、重试与响应读取。网页渐进扫描的分块、让出主线程及变更补扫位于 `src/content/progressive-scan.ts`，被遮挡内容的重扫队列位于 `hidden-scan-roots.ts`。正文采集测试使用与产品相同的渐进扫描入口。

Google 免费翻译由 `google-web-transport.ts` 管理两个批量协议，优先 `translateHtml`，必要时切换到 `clients5.google.com/translate_a/t`。前端请求信息仅从固定 Google 来源读取并短暂缓存在内存中，不执行下载脚本；`google-context.ts` 负责转义原文和严格校验 HTML 段落对应，无法对应时使用备用协议按段翻译。备用 GET 请求保留本地换行并限制编码后的 URL 长度；两条协议共用单次操作期限，取消后不再切换，限流时保留 `Retry-After`。`tests/google-web-transport.test.ts` 与 `tests/google-context.test.ts` 覆盖协议、响应校验和生命周期。

DeepL 适配位于 `src/background/providers/deepl.ts`，负责语言代码、按条数与 UTF-8 请求体大小分批、结果顺序及错误状态；空接口地址按密钥选择官方 Free / Pro 服务。上下文通过独立参数传递，不拼入计费原文；请求复用现有的临时来源请求头兼容规则，仅作用于扩展自身的目标 POST 地址。Index-Translate 复用 OpenAI 兼容请求链路，提供本地桥接预设、关闭思考的请求参数及前置思考块过滤。两项服务纳入设置规范化、性能参数、请求模板（Index-Translate）和备份恢复。`tests/deepl-provider.test.ts`、`tests/index-translate-provider.test.ts` 通过模拟接口验证协议和异常，`tests/options-provider-state.test.ts` 检查界面保存。构建后运行 `npm run test:translation-providers` 可检查实际扩展请求和窄屏设置页，支持 `-- --edge`、`-- --firefox`；报告位于 `.npm-cache/translation-providers/`。这些测试不使用真实密钥、不访问在线翻译服务或安装模型。

`src/content/text-flow.ts` 根据计算样式和交互归属，将连续文本识别为共享范围。鼠标和触屏通过原生文字命中定位具体节点；悬停、快捷键和整页采集共用同一套边界，首尾裸文本无需 `<p>` 包裹。行内链接与格式保持在同一范围，独立块及布局字段分别处理，连续 `<br>` 分段，单个显式换行使用受保护标记传输。`text-flow-sources.ts` 在需要时为匿名范围建立可撤销的源容器，保留原始节点；`inline-translation.ts` 使用相同的排版判断复用原始格式节点。返回译文前再次校验范围，布局已变化时丢弃旧结果。站点适配只补充正文政策或专有内容读取方式。

`tests/text-flow.test.ts`、`tests/line-break-paragraphs.test.ts` 和 `tests/page-translation.test.ts` 覆盖标签与包装变化、CSS 行内/块级切换、长段落、显式换行、动态更新和精确恢复。构建后运行 `node scripts/test-text-flow.mjs --edge` 或 `--firefox`，用独立浏览器及本地模拟服务检查原生点选、首尾裸段、三种显示模式、链接与按钮、整页及增量翻译；结果保存在 `.npm-cache/text-flow/`。

可见性判断沿插槽实际渲染路径检查样式，分别处理顶层浮层、定位包含块、根容器的溢出传播、绘制包含和基本裁剪形状。内容归属与原文恢复继续使用原 DOM 路径。构建后运行 `node scripts/test-content-visibility.mjs`，可加 `--edge` 或 `--firefox`，使用离线样例和本地模拟翻译验证浏览器原生交叉区域、三种显示模式、链接、动态弹窗及原文恢复；报告保存在 `.npm-cache/content-visibility/`。修改可见性逻辑时，应保留可见与不可见的成对样例。

网页翻译使用绑定到原节点的写入计划。`translation-boundaries.ts` 将自定义组件、插槽和交互元素作为独立范围；`dom-roots.ts` 发现组件并记录实际插槽路径。`TextSegment.text` 保留可读原文，`requestText` 按需生成用于传输的格式标记。`inline-translation.ts` 只接纳已确认的句内格式，替换模式复用原文本和格式节点，双语模式生成展示副本。共享校验器检查标记数量、配对、嵌套和非空内容；失效结果不写入页面，后台对损坏标记执行有界重试和保留结构的分片回退。本地引擎将这些格式标记转换为受限 HTML，利用 Bergamot 对齐后再还原标记；其他服务继续使用受保护的文本协议。

开放的 Shadow DOM 直接读取 `element.shadowRoot`，Firefox 也可直接读取封闭根。为减少 Edge 的扩展活动日志写入，Chromium 整页扫描只对自定义元素、有 `is` 或 `exportparts` 属性的宿主、带 ID 的空挂载点以及含直接插槽子元素（`[slot]`）的宿主查询封闭根。没有这些特征的普通元素若使用封闭根，整页扫描可能遗漏其内部文本。定位框架时还检查匿名空挂载点，划词时按焦点和选区边界查找。

同一页面框架内的启动脚本和翻译脚本通过弱引用共享查询结果。已发现的封闭根随宿主复用。未命中结果仅在同一轮内复用，每次开始整页翻译都会清空，防止漏掉尺寸和外部 DOM 都没有变化的晚加载组件。增量扫描在组件升级、重新挂载、子节点变化或出现新插槽线索时重查相关宿主。布局、插槽路径和译文校验只读取原生属性与已有结果。

悬浮菜单的「重新翻译」会通过 `FRAME_SESSION_ACTION` 和 `FRAME_APPLY` 传递一次性 `fullShadowScan`。主文档和允许翻译的嵌入文档在该次扫描中还会检查没有明显特征的普通宿主。该标志不写入会话快照，服务出错后的「重试翻译」、后续导航、自动更新和增量扫描均保持常规范围。扩展界面不参与补查。该操作在组件密集的网页上可能增加浏览器活动记录。

扩展页面优先读取随包语言文件。内容脚本按浏览器接口和消息键缓存本地化模板，进度数字和错误详情等参数在本地一次替换。OCR 和本地模型控件仅在可见且正在安装或下载时轮询，重新显示时刷新一次。弹窗收到当前标签页主文档的状态变更通知后同步，只有等待页面加载或跟踪翻译进度时才持续查询。

自动翻译在没有子框架或已关闭嵌入页面翻译时跳过 `FRAME_SESSION_SAMPLES` 请求。视频发现仍会在可见页面定时检查播放器，空闲时不向后台上报状态。通过后台打开字幕时，若标签页包含子框架，后台并行查询各框架的播放器优先级，最多等待 500 毫秒，然后按优先级尝试打开，保留主页面作为后备。

运行 `npm test -- tests/shadow-content.test.ts tests/page-translation.test.ts tests/floating-interaction.test.ts tests/frame-runtime.test.ts tests/frame-session.test.ts` 检查封闭组件、动态更新、完整扫描和嵌入页路由。运行 `npm test -- tests/video-frame-capture.test.ts tests/i18n.test.ts tests/ocr-control.test.ts tests/local-control.test.ts tests/popup-interaction.test.ts tests/auto-translation.test.ts tests/video-discovery.test.ts tests/video-background.test.ts` 检查界面刷新、自动翻译采样和播放器发现。排查 Edge 的 `ExtensionActivityEdge` 增长时，将页面初始化、整页翻译、动态更新和空闲时段分开统计。[Edge 复测记录](performance/edge-activity.md)列出了活动库统计和不同构建的调用次数，实际写入行数和文件增长量需要在浏览器端单独测量。

`npm run test:structured:edge` 和 `npm run test:structured:firefox` 使用独立浏览器配置与本地翻译服务，检查开放/封闭组件、原节点身份、格式顺序、点击行为、动态更新及精确恢复。真实本地模型验证使用 `npm run test:structured:local`，需先构建 Firefox，并通过 `LOCAL_MODEL_FIXTURE_DIR` 指向已有的 `en-zh-Hans` 模型目录；测试校验模型文件哈希，不下载模型。模型 HTML 对齐结果不符合结构约束时，测试同时检查受保护文本回退。

普通配置保存通过 `SAVE_SETTINGS` 同时提交编辑结果和读取时的 `previousSettings`。后台按顺序合并本次变更，保留其他页面修改的字段；服务配置按稳定 ID 合并，避免覆盖其他服务的凭据或重新创建已删除服务。完全重置由确认窗口触发 `RESET_SETTINGS`，在共享写入队列中完整替换为默认配置，并返回该次写入结果。界面等待已有保存完成，且只在重置成功后更新表单与保存基线；取消或写入失败保留原配置、密钥及草稿。新增保存入口应遵循同一约定，避免直接写入整个配置对象。

重置确认与交互保护位于 `src/options/reset-settings.ts`。入口和确认按钮复用警告色 `--wp-danger`，通过 `--wp-on-danger` 自动选择可读文字色。确认窗口默认聚焦取消；未提交时支持 Esc，写入期间禁止重复确认与提前关闭。使用 `npm run test:settings-reset`、`npm run test:settings-reset:edge`、`npm run test:settings-reset:firefox` 验证真实取消、确认、密钥清除、不同配色对比度和窄屏布局，均使用独立测试配置。

设置备份格式与字段校验位于 `src/shared/settings-backup.ts`，界面位于 `src/options/settings-backup.ts`。配置仅使用 TOML，由固定版本的 `smol-toml` 解析与序列化，禁止不安全键并限制嵌套深度。TOML 格式 v1 带有固定类型标记、格式版本、扩展版本、导出时间和 `includesKeys` 标记，仅导出声明的配置字段。`pdfTranslationPageRadius` 在文件中用 `"all"` 表示内部的无限范围空值；多行提示词与模板复用库的转义规则输出为 TOML 多行字符串。解析错误仅提示行列，不显示可能含凭据的源码片段。

术语批量添加由 `src/options/glossary-batch.ts` 解析独立 TOML、设置备份中的术语分组及 UTF-8 CSV / TSV。`src/options/glossary-batch-dialog.ts` 预览所选分组并检查剩余容量，确认后为新增条目生成独立 ID，追加到当前表单草稿，沿用 `SAVE_SETTINGS` 保存。完整设置备份仍使用 TOML v1，导入时允许省略术语分组与条目的 ID、条目的站点，显式重复的 ID 仍由校验拒绝。使用 `npm test -- tests/glossary-batch.test.ts tests/options-navigation.test.ts tests/glossary.test.ts tests/settings-backup.test.ts tests/settings-sync.test.ts tests/i18n.test.ts` 检查解析、导入、草稿与备份兼容性。

默认导出由 `src/shared/settings-backup-credentials.ts` 清除凭据、自定义地址、提示词、请求头、模板和自定义 OCR 配置。可包含任意请求内容的字段只保留与内置配置完全相符的值。确认窗口每次恢复为无密钥选项，用户勾选「包含密钥」后才导出完整设置。旧版第 1 版备份仍可导入。导入无密钥备份时继续校验专用凭据字段和可识别的认证值，以兼容保留了自定义请求配置的旧文件。

导入通过 `IMPORT_SETTINGS` 在后台重复校验文件，再经共享写入队列完整替换设置；两种模式均不合并本机凭据，无密钥导入会清空旧凭据并明确提示重新配置。后台在写入前检查当前 OCR 后端；内置模型缺失时只关闭图片翻译，自定义服务检查配置且不发起识别请求。校验或写入失败不会更新表单基线，也不会清空其他存储。新增配置字段或服务类型时须同步更新备份字段声明与无密钥投影；不兼容的结构调整须升级格式版本并实现迁移。

OCR 后端入口为 `src/background/ocr.ts`，HTTP 协议校验、请求及取消位于 `src/background/ocr-service.ts`，配置归一化位于 `src/shared/ocr-service.ts`，设置与样例预览位于 `src/options/ocr-service.ts`。[接口协议](ocr-service.md)约定像素坐标与大小限制。HTTP 模式不启动本地 OCR 运行环境，不将图片传给文本翻译服务，不自动重试或回退；存储变更取消过期识别任务，翻译入口在识别后及缓存写入前重复检查配置。模型缓存版本由用户维护，以处理服务端同名权重更新。`TEST_OCR_SERVICE` 与 `CANCEL_OCR_TEST` 仅接受扩展设置页的消息。

`tests/ocr-service*.test.ts` 覆盖协议、异常响应、有界读取、认证、取消、缓存隔离、备份与设置。浏览器集成检查使用 `node scripts/test-ocr-service.mjs`（Edge 加 `--edge`），通过本机模拟 OCR 与翻译服务验证配置、识别预览、图片覆盖和窄屏布局，不下载模型、不联系真实服务。检查同时覆盖图片翻译的右键菜单与悬浮窗独立开关、总开关保留子选项，以及关闭悬浮窗后保留已有译文；结果保存在 `.npm-cache/ocr-service/` 的对应浏览器目录。

使用 `npm run test:settings-backup`、`npm run test:settings-backup:edge` 或 `npm run test:settings-backup:firefox` 验证实际下载、导入确认、配置与表单同步、缺失模型、后续普通保存及窄屏布局。测试使用独立浏览器配置和模拟凭据，不调用翻译服务。

X 图片菜单适配位于 `src/content/x-image-context-menu.ts`。仅在 X 拦截图片右键且出现 `copyPhotoLinkContextMenuItem` 时注入图片翻译入口，保留原有操作，复用当前图片节点与来源快照。翻译前先让站点关闭菜单；Esc 未被处理时，向当前菜单层的遮罩或外层发送关闭交互，不点击复制、发帖或图片。异步关闭通过代次区分，避免影响随后重开的菜单。`tests/x-image-context-menu.test.ts` 覆盖菜单生命周期、重复图片、键盘及主机范围；构建后运行 `node scripts/test-x-image-menu.mjs`（Edge 加 `--edge`），用站点菜单结构样例、本地 OCR 与翻译服务检查实际右键、选中图片覆盖、入口开关、明暗主题、窄屏边界，以及忽略模拟 Esc 时不同遮罩事件的关闭行为。报告与截图保存在 `.npm-cache/x-image-menu/`，样例不等同于实时站点验证。

图片右键菜单通过 `src/shared/content-access.ts` 识别当前浏览器的已知受限域名与内置页面，随标签切换、导航及窗口焦点更新可用状态。受限页显示禁用原因；点击处理还会检查主页面和目标框架，避免旧菜单把浏览器限制误导到 OCR 设置。普通网页缺失内容脚本时仍提示刷新，继承来源的空白框架保留支持。`tests/content-access.test.ts`、`tests/image-context-menu.test.ts` 覆盖这些分支；构建后运行 `node scripts/test-image-menu-access.mjs --edge`（Chromium 去掉 `--edge`），以独立扩展副本和配置访问真实商店页面，验证连接确实被拒绝、没有设置页跳转及普通网页与商店之间的菜单切换。该检查需要联网打开公开商店，但不识别或上传商店图片，报告保存在 `.npm-cache/image-menu-access/`。

Chrome / Edge 使用后台 Service Worker，并通过 offscreen 文档承载需要 DOM 或 Worker 的本地能力；Firefox 使用后台事件页和隐藏 iframe。相关适配入口为 `build/manifest.ts` 与 `src/background/offscreen.ts`。

Mozilla 模型 CDN 会拒绝 Chromium 的 User-Agent。`src/background/local-model-compatibility.ts` 为扩展发起的官方模型 GET 请求设置 WuPage 下载标识，覆盖自动下载与设置页中的文件链接；规则不匹配其他网站请求，Firefox 保留原生标识。Chromium offscreen 文档通过后台取得界面语言，再读取扩展内的语言包，避免缺少 i18n API 时显示消息占位符。

`node scripts/test-local-translation.mjs` 默认下载真实英译中模型，检查自动下载、两类手动文件链接的校验值和断网翻译。设置 `LOCAL_MODEL_FIXTURE_DIR` 可复用已有模型，在本地模拟 HTTP 503、下载中断及续传，并检查离线导入；无需访问模型 CDN。

后台重启后，`src/background/frame-sessions.ts` 从浏览器的当前文档树恢复页面登记。主页面和嵌入页面通过同步的 `FRAME_IDENTIFY` 返回文档标识，已启用的翻译运行时同时返回本地状态；该应答不等待后台请求、不启动翻译。只有文档身份仍有效且会话编号一致时才恢复统计，避免把导航前的状态用于新页面。`npm run test:background-resume` 和 `npm run test:background-resume:edge` 在静态页面保持打开时终止真实后台，检查首次翻译、跨域嵌入页面、停止及已有译文恢复；全部请求使用本地模拟服务。

## 环境搭建

需要 Node.js 22 或更新版本及 npm。

```bash
git clone https://github.com/mr-wuliu/wupage.git
cd wupage
npm ci
npm run build
```

普通构建会校验 `vendor/ocr/` 和 `vendor/bergamot/` 中的运行库及其构建输入。模型安装与翻译服务配置通过扩展界面完成。

在 Linux 或 WSL 准备 Python 3.11+、Git、Node.js 和 C/C++ 工具链后，可用以下命令重建本地推理引擎。

```bash
python3 -m venv .npm-cache/wasm-venv
. .npm-cache/wasm-venv/bin/activate
pip install -r build/ocr/requirements.txt
python3 build/ocr/build.py --work-dir .npm-cache/ocr-build-native
python3 build/bergamot/build.py --work-dir .npm-cache/bergamot-build
```

OCR 的两个模型决定算子、版本和张量类型。模型加载与图优化库按体积编译，预测内核保留 SIMD 和 `-O3`。Bergamot 与 npm Worker 使用同一原生源码版本，编译时省去训练新词表的代码。升级后可用 `OCR_BASELINE_DIR` 指向旧版解压目录运行 `npm run test:ocr-runtime`，再以 `LOCAL_MODEL_FIXTURE_DIR` 指向缓存的英中模型运行 `npm run test:structured:local`。

## 本地开发

1. 根据改动所属的界面、阅读场景或后台能力定位模块；跨模块通信先查看共享消息类型。
2. 启动对应浏览器的监听构建，修改源码后检查构建输出。
3. 在扩展管理页重新加载扩展，并刷新用于验证的网页。
4. 按需补充能复现问题的测试或本地样例，执行与改动范围相符的验证。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 监听源码，持续生成 Chrome / Edge 构建到 `dist/` |
| `npm run dev:firefox` | 监听源码，持续生成 Firefox 构建到 `dist-firefox/` |
| `npm run build` | 生成 Chrome / Edge 生产构建 |
| `npm run build:firefox` | 生成 Firefox 生产构建 |

Chrome / Edge 在扩展管理页开启开发人员模式，加载 `dist/`；具体入口见 [README 安装说明](../README.md#安装)。Firefox 154 或更新版本可在 `about:debugging#/runtime/this-firefox` 临时加载 `dist-firefox/manifest.json`，源码更新后点击「重新载入」并刷新网页。

监听构建只更新输出文件，浏览器中的扩展和已有网页仍需重新加载。排查问题时使用独立浏览器资料，避免与已安装的商店版同时作用于同一页面。

修改配置结构时，保留旧设置的默认值与迁移逻辑；新增服务时接入已有服务适配与错误处理；调整公共界面时复用配色变量和 `src/shared/ui-icons.ts`，保持各入口一致。

## 验证改动

划词翻译的选区快照和回填位于 `src/content/selection-source.ts`。普通输入框保存原值及字符偏移，可编辑区域保存原范围和编辑器内容；回填前校验快照，并优先通过浏览器编辑操作保留输入通知和撤销记录。编辑区选区直接使用当前翻译服务，正文继续保留单词查词。`npm run test:selection` 使用本地样例和模拟服务验证部分选区、受控输入通知、表单值、原生撤销、只读及密码框、嵌入页面和窄屏布局；可加 `-- --edge` 验证 Edge。`npm run test:selection:firefox` 使用同类本地输入样例验证 Firefox 的回填及撤销。

PDF 阅读器通过 `src/pdf/selection.ts` 复用划词卡片。选区须位于同一页的原文文本层，短语翻译使用独立的 PDF 请求和阅读器当前的语言、服务及文档来源。关闭卡片、更换文档或回收选区所在页时取消该请求。`npm run test:selection` 也会在真实 PDF 文本层双击查词、跨行选句并核对发送给模拟服务的文字和语言。

输入翻译在页面内识别三次连续空格并清理本次手势产生的空格，复用编辑器快照和原生回填。后台按保存的模板 ID 解析服务和提示词，输入内容不写入持久翻译缓存。构建后运行 `npm run test:input`，可加 `-- --edge` 或 `-- --firefox`，使用本地模拟服务验证菜单、回填、撤销、AI 提示词隔离和模板排序。

网页组件内的划词通过 `Selection.getComposedRanges()` 读取，沿选区边界逐层解析开放或封闭的 Shadow DOM，不扫描整个页面。Bilibili 等评论组件里的实际选区可能被旧的 `isCollapsed` / `getRangeAt()` 报告为空范围，因此不能先用这些旧结果排除选区。实现兼容早期参数形式及无此 API 的浏览器；端点分属不同组件树时不扩大或提交选区。构建后运行 `node scripts/test-selection-components.mjs`（Edge 加 `--edge`），以本地评论样例和模拟翻译服务验证原生鼠标选区、四层组件、封闭组件、插槽、反向选择、圆点与下划线，以及保存开关后的即时生效，报告位于 `.npm-cache/selection-components/`。

先运行受影响模块的测试，例如：

```bash
npm test -- tests/appearance.test.ts
```

业务改动的基础检查为：

```bash
npm run typecheck
npm test
npm run build
```

涉及 DOM、布局、浏览器权限或消息生命周期时，再运行对应浏览器验证。`package.json` 中的 `test:*` 命令列出全部入口，例如 `test:page`、`test:appearance` 和 `test:firefox`；运行前先构建对应的 `dist/` 或 `dist-firefox/`。

Chromium 浏览器测试需要可导入的 Playwright 和可用浏览器，可单独准备：

```bash
npm install --no-save --package-lock=false playwright
npx playwright install chromium
npm run test:page
```

也可通过 `PLAYWRIGHT_MODULE` 指定已有 Playwright 模块。浏览器路径由对应脚本的 `CHROME_TEST_BROWSER`、`EDGE_TEST_BROWSER`、`PDF_TEST_BROWSER` 或 `FIREFOX_BINARY` 指定；Firefox 测试使用本机浏览器及 Marionette。

浏览器验证通常使用独立资料目录、本地样例和模拟翻译服务，报告与截图保存在被 Git 忽略的 `.npm-cache/`。OCR、本地模型与部分 PDF 验证可能下载公开数据，运行前查看对应脚本。样例通过说明流程和排版符合预期，真实站点兼容性与译文质量仍需分别验证。

Google 免费入口使用 `npm run test:google` 验证实际 Chrome 扩展中的首选协议、上下文段落、429 备用切换、冷却和凭据隔离；Edge 使用 `node scripts/test-google-web.mjs --edge`。默认模拟全部翻译响应；加 `--live` 后只向 Google 发送脚本中固定的英文样本，429 仍由测试模拟，不制造真实限流。报告保存在 `.npm-cache/google-web/`，不记录请求 key、请求头或完整查询地址。

Twitch 聊天正文适配位于 `src/content/twitch-content.ts`，仅对 Twitch 消息正文放宽侧栏过滤，昵称保持原样；消息按正文容器分组，避免与作者、相邻消息合并。`tests/twitch-content.test.ts` 覆盖正文识别、独立聊天窗口、增量扫描、原文恢复及隐藏和编辑区域过滤。构建后运行 `node scripts/test-twitch-chat.mjs`（Edge 加 `--edge`），使用本地页面和模拟服务验证完整扩展的动态消息、节点复用、三种显示模式及 1400、390、312 像素窗口；无需登录或访问 Twitch。

邮件列表排版使用 `npm run test:mail-layout` 检查表格、网格和 Gmail 式弹性布局，Edge、Firefox 分别使用 `test:mail-layout:edge`、`test:mail-layout:firefox`。用例涵盖宽窄窗口、四种显示模式、等待占位、动态新增行和恢复原文，检查标题、标签、预览与时间的排列，以及包含 `<wbr>` 的邮件正文能否整段翻译并自然换行。涉及分段、渲染或公共译文样式时应运行此项检查。

整页翻译的滚动性能可用 `node scripts/benchmark-comment-feed.mjs --rounds=3 --comments=100,1000` 复测。该程序在本地模拟翻译服务，分别测量未安装、待机、翻译中和恢复原文四种状态。样例、指标口径和十轮节点回收的运行方式见[长评论页面性能基线与优化方案](performance/scrolling.md)。

Outlook 网页在根节点设置 `translate="no"`。`src/content/content-policy.ts` 仅对列出的 Outlook 主机忽略这一根节点属性，邮件内部的 `translate="no"`、`notranslate`、编辑区及用户排除规则继续生效，不改写页面原有属性。`tests/outlook-content.test.ts` 覆盖正文采集、语言采样、段落翻译与恢复；构建后运行 `npm run test:outlook`（Edge 加 `-- --edge`），以本地模拟页面和服务验证三种显示模式、动态邮件、原文恢复与宽窄窗口，无需登录或访问邮箱。

嵌入文档连接使用 `npm run test:frame-connection` 验证；Edge、Firefox 分别使用 `test:frame-connection:edge`、`test:frame-connection:firefox`。脚本仅修改临时复制的构建，通过移除测试文档的消息接收器触发浏览器原始连接错误，覆盖隐藏辅助文档失联、无离开通知的文档删除、可见正文失联及新文档重新接入。隐藏辅助文档的不可访问状态保留在 Debug 中，可见正文和主页面的真实错误仍须上报。

扩展重载使用 `npm run test:extension-reload` 验证，Edge 对应 `test:extension-reload:edge`。测试保留正在翻译的视频页和等待视频的嵌入页，重载测试扩展后检查旧任务停止、原字幕恢复、不再产生未捕获异常，并确认刷新页面后能重新翻译。

触屏交互使用 `npm run test:mobile` 检查 320、360、390、430 像素宽度下的菜单、悬浮球长按、一次性段落点选、选区取消事件恢复、短视口划词卡片及图片按钮。`npm run test:floating-responsive` 补充平板横竖屏、鼠标与触屏切换、动态页面上的菜单稳定性。两项检查均使用本地样例和模拟翻译服务，不安装 OCR 或语言模型；可通过 `PLAYWRIGHT_MODULE` 和 `PDF_TEST_BROWSER` 指定工具与 Chromium 浏览器路径。

手机真机复查包括系统长按选词、拖动选区手柄、软键盘弹出、浏览器工具栏伸缩，以及图片长按菜单。桌面 Chromium 的触屏模拟不能替代 Android 浏览器对这些系统交互的验证。

## 调试

网页内容脚本在目标网页的开发者工具中调试；弹窗、设置页和 PDF 工作区使用各自的开发者工具。后台日志从扩展管理页的 Service Worker 检查入口查看，Firefox 使用 `about:debugging`。翻译链路的请求状态和错误可通过扩展的 Debug 面板查看。

构建默认不生成 source map。本地排查需要时，可在 PowerShell 中开启后重新构建：

```powershell
$env:WUPAGE_SOURCEMAP = '1'
npm run build
```

定位问题时先区分内容采集、任务调度、服务响应和译文渲染，再用最小页面或模拟响应复现。提交日志与样例前移除密钥、登录信息和敏感正文。

## 相关资料

- [PDF 排版验证](pdf-regression.md)：复杂文档样本与专项验证方法。
- [版本记录](releases/)：已发布版本的功能变更与修复说明。
