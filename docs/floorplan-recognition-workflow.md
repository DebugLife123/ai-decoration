# 户型识别生成（独立五节点工作流）

入口：个人工作区 → AI创作 → 户型识别生成，路由 `/floorplan-recognition`。
这是独立模块，不调用已有全屋生成或 CAD 工作流。只复用登录身份校验、积分钱包、AI HTTP 连接池、环境配置和产品视觉规范。

## 五个节点与确认点

1. **户型分析**：视觉模型根据原图输出房间、墙体、门窗、空间关系和不确定项。只接受清晰单层住宅二维图。输出经 Zod 校验；不支持的输入停在确认页。用户可改房间名称、补充偏好，并核对识别结果。结构识别错误时应换图重新识别。
2. **设计规划**：文本模型输出全屋统一的配色、地板、墙面、灯光、家具与每个空间的取景位置、朝向。服务端校验每个房间恰好覆盖一次；仅允许在原图明确开放连通的空间之间分组。
3. **空间生图**：图片编辑接口输入原始户型图、对应空间信息和同一份设计规范。逐空间执行，不使用生成图作为其他空间的结构依据。
4. **质量复核**：视觉模型同时接收原图和效果图，检查空间结构、门窗、空间关系、风格；同时记录图片可见内容供报告使用。任何明确失败最多从原图重新生成一次。无法判断、复核超时须用户确认。重生成后仍明确失败的图片不能进入报告；网络失败不自动重发生图请求。
5. **汇报生成**：文本模型依据户型、设计规范、通过/用户确认图片的复核描述生成文案。纯文本模型不需要接收图片。严格核对交付空间列表，不允许模型增加已交付空间。浏览器用固定模板生成可编辑文字的 PPTX 和 1920×1080 页面图像型 PDF，中文使用系统字体。未交付空间、不确定项、人工确认项由程序强制写入报告，不能由模型省略。

空间生图与复核交替执行。全部通过时自动进入汇报；需要人工确认时等待用户选定采用的空间。部分交付明确标记为“部分空间方案”。报告失败支持只重试报告，不再次生图。

## 配置与接口要求

沿用 `.env.example` 中的服务端变量：

- `CODEX2API_API_KEY` 或 `AI_API_KEY`：视觉/文本 API 密钥。
- `AI_BASE_URL`：兼容 OpenAI 的服务地址，允许以 `/v1` 结尾。
- `AI_WORKFLOW_API_PREFIX`：仅用于本独立模块，未设置时默认 `/v1`；设置为空字符串时直接使用根路径。例如本次 codex2api 接口实际为 `/chat/completions` 和 `/images/edits`，需要设为空。不会改变旧模块的路径规则。
- `AI_VISION_MODEL`：支持多图片输入的视觉模型。
- `AI_TEXT_MODEL`：可选，默认使用 `AI_VISION_MODEL`；用于设计规划及报告。
- `AI_IMAGE_MODEL`、可选 `AI_IMAGE_API_KEY`：支持 `/v1/images/edits` 单图片 multipart 输入和 `b64_json` 输出的图像模型。不会下载模型返回的任意 URL。
- `AI_ANALYSIS_TIMEOUT_MS`：视觉/文本调用超时；`AI_IMAGE_TIMEOUT_MS`：生图超时。
- `BACKEND_URL`、`CREDIT_GATEWAY_SECRET`：既有业务身份服务与积分钱包。需要运行业务后端，并配置相同的钱包密钥。

前端不持有模型密钥，生产代码无模拟模型开关。业务身份以服务端 `/api/v1/auth/me` 验证，任务按用户隔离。

每次成功识别扣 1 积分，每次成功生图扣 1 积分，包括因明确问题而重新生成的图片。规划、复核、报告不额外扣分。使用既有钱包预留/结算/退回机制，失败请求退回本地预留；上游超时是否收费由上游决定。

## API

所有接口均位于 `/api/floorplan-workflow/`，需要个人账号 Bearer token。

- `GET config`：配置可用状态及扣分说明，不返回密钥。
- `POST jobs`：`{ image: dataURL, style, preferences }`，返回 202 和任务快照。
- `GET jobs/:id?revision=N`：查询快照；无变化返回 204，不重复传输图片。
- `POST jobs/:id/action`：
  - `{ action: "continue", confirmed: true, labels: { roomId: "名称" }, notes: "..." }`
  - `{ action: "confirm", acceptedIds: ["spaceId"] }`
  - `{ action: "retry" }`：重试失败的分析、规划或报告节点。

结构定义：`src/features/floorplanWorkflow/schema.ts`。

## 范围与运行限制

- 图片支持 PNG/JPEG/WebP，最大 12 MB，浏览器预处理最长边 2560，短边至少 400 像素。图纸需完整，不支持 PDF 输入。
- 每套最多识别 12 个空间；每个空间最多 2 次生图。当前同时执行 2 个任务，最多保留 12 个任务。
- 服务端任务存于内存，最后更新后保留 1 小时；重启会失效。浏览器 IndexedDB 为每个账号保存最近一套方案（包括原图和已生成图片），刷新可继续轮询，完整方案可离线重新导出。浏览器存档不是云端项目存储。
- 已进行真实模型接口与单张合成户型样本测试，结果见 `docs/floorplan-model-live-check.md`。尚未通过真实住宅图纸样本集评估结构遵循率与稳定性。

## 验证

```powershell
npm run build
npm run lint
npm run test:floorplan-workflow
npm run test:floorplan-workflow:browser
```

`qa/floorplanWorkflow.smoke.mjs` 使用仅监听 loopback 的独立模拟上游和身份服务，配合 Playwright 检查实际页面、HTTP 接口和文件导出；不会读取真实密钥或调用外部 AI。测试图片属于明确的测试素材，不代表模型生图能力。

浏览器测试默认使用 Windows 已安装的 Edge；其他平台先执行 `npx playwright install chromium`。也可用 PLAYWRIGHT_CHANNEL 指定浏览器。测试输出位于 test-output/floorplan-workflow（已忽略）。




## 真实模型适配器实测

仅从本地 `.env` 读取配置，避免继承的系统密钥覆盖本次测试配置。以下命令会产生真实模型费用，输出保存在 Git 忽略的 `test-output/floorplan-live/full-workflow`：

```powershell
node --experimental-strip-types qa/floorplanWorkflow.live.mjs <户型图.png> --run
```

此脚本调用识别、规划、生图、双图复核和报告模型，按每空间最多纠错一次执行；不确定项不自动确认，只将复核通过空间写入报告。它测试模型适配器，不代表业务登录与积分钱包完成真实联调。
