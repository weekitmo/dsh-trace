# dsh-trace

`dsh-trace` 是一个面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 Web 插件，为轨迹旁边增加 **请求追踪** Tab，把大模型请求从“黑盒调用”变成可检查的完整 HTTP 交换记录。

插件当前针对 DSH `0.1.2-alpha.2` 开发，界面沿用 DSH 的设计 Token，支持浅色、深色、跟随系统主题，以及桌面端和移动端布局。

## 效果预览

### 对话阅览

将已经捕获的请求体和响应体还原为可阅读的对话结构，显示请求上下文、模型响应、思考过程、工具定义、工具调用和工具结果。

![请求追踪：对话阅览](docs/screenshots/request-trace-conversation.png)

### 接口数据

需要检查网络细节时，可以切换到接口数据，查看请求概览、请求头、响应头，以及格式化或原始的请求/响应 Body。

![请求追踪：接口数据](docs/screenshots/request-trace-interface.png)

### 移动端

窄屏下自动切换为“请求列表 -> 请求详情”的进入和返回流程，不需要横向滚动。

![请求追踪：移动端](docs/screenshots/request-trace-mobile.png)

## 功能

- 在 DSH 轨迹旁增加 `请求追踪` Tab，按当前会话筛选请求。
- 记录实际发出的 HTTP method、URL、请求头、请求体、响应状态、响应头、响应体、耗时和重试次数。
- 通过 `对话阅览`查看语义化请求和响应；通过 `接口数据`查看传输层原始数据和格式化数据。
- 支持 OpenAI Chat Completions、OpenAI Responses、Anthropic，以及常见 Gemini-compatible 请求和响应格式。
- 支持普通 JSON、SSE 流式响应、推理内容、工具调用、工具结果和附件标记。
- 请求列表支持自动刷新、手动刷新、分页加载、复制 URL 和清空全部追踪记录。
- `可用工具`目录默认折叠，工具参数可以单独展开查看。
- 默认只保留最近 24 小时，并可在 DSH 设置中选择 24 小时、3 天、7 天或自定义时长。
- 主题跟随 DSH，支持浅色、深色和系统主题；详情页适配移动端。

模型渠道和模型目录不属于本插件的功能范围。DSH 已经在自带的 **设置** 页面提供模型配置，插件不会额外读取、发现或修改模型配置。请求追踪中显示的“渠道”和“模型”仅用于标识具体请求。

## 安装

### 环境要求

- Node.js `^22.19.0` 或 `>=24.0.0`
- pnpm `11.7.0`
- DeepSeek Harness `0.1.2-alpha.2`

### 从本地 checkout 安装

在本仓库目录执行：

```sh
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add .
```

安装完成后重启 DSH Web：

```sh
dsh web
```

插件自带 `cordis.patch.yml`，通过 `dsh plugin` 安装后会自动加入 Web profile 的组合包，不需要手动向 DSH 配置文件插入插件。

开发期间修改源码后，需要重新执行 `pnpm run build`，再重启 `dsh web`。卸载插件：

```sh
dsh plugin --profile web remove dsh-trace
```

## 使用方式

1. 打开一个已有内容的 DSH 会话。
2. 在会话顶部切换到 `请求追踪`。
3. 从左侧请求列表选择一次模型 HTTP 请求。
4. 在详情顶部切换 `对话阅览` 或 `接口数据`。

只有 DSH 在 `llm/stream` 上下文中通过 `globalThis.fetch` 发出的模型请求会被捕获。浏览器 RPC、工具调用和其他插件的 HTTP 请求不会进入此列表。一个逻辑请求的多次 provider 重试会作为独立的 HTTP attempt 显示，并保留相同的逻辑请求 ID。

## 保留时间设置

在 DSH **设置 > 通用 > 请求追踪保留时间** 中配置：

- 最近 24 小时
- 最近 3 天
- 最近 7 天
- 自定义数值，单位可选小时或天

默认值是 24 小时。设置通过 DSH Settings 服务写入 `$DSH_HOME/settings.yaml`，保存后立即生效，不需要重启。修改保留时间时会立即压缩并清理过期记录；DSH 运行期间每小时还会执行一次清理，即使没有新的模型请求也不会长期保留过期数据。

## 数据存储与性能

请求追踪数据存储在插件自己的目录，不会混入 DSH 会话轨迹：

```text
$DSH_HOME/dsh-trace/requests.jsonl
```

未设置 `DSH_HOME` 时，DSH 默认使用 `~/.dsh`。目录和文件使用 owner-only 权限创建。

当前使用有边界的 JSONL，而不是 SQLite：

- 正常写入是串行的追加操作，不需要每条记录都重写整个文件，也不需要为每条记录执行 `fsync`。
- 请求列表只读取内存中的摘要，不会在每次轮询时解析完整的请求体和响应体。
- 详情读取使用内存中的 `id -> byte offset/length` 索引，只解析选中的 JSONL 行。
- 启动和触发压缩时会扫描文件，清理损坏行和过期记录，并通过临时文件加原子替换完成压缩。
- 默认有 10,000 条记录和 128 MiB 文件大小上限，另外对单条请求体和响应体设置字节上限。

这个方案适合本地、单用户、有限容量的诊断数据。若未来需要更高持续写入吞吐、复杂索引查询或多进程同时写入，再迁移 SQLite 会更合适。

## 配置上限

保留时间建议通过 DSH 设置页面修改。其他存储和采集上限可以在 `$DSH_HOME/profiles/web/cordis.patch.yml` 中覆盖插件配置：

```yaml
- id: dsh-trace
  config:
    retentionHours: 24
    maxRequestBodyBytes: 1048576
    maxResponseBodyBytes: 4194304
    maxRecords: 10000
    maxStorageBytes: 134217728
```

配置项说明：

| 配置项 | 默认值 | 说明 |
| --- | ---: | --- |
| `retentionHours` | `24` | 保留时长，单位为小时；设置页面的值会覆盖它 |
| `maxRequestBodyBytes` | `1048576` | 单条请求 Body 的最大捕获字节数 |
| `maxResponseBodyBytes` | `4194304` | 单条响应 Body 的最大捕获字节数 |
| `maxRecords` | `10000` | JSONL 中最多保留的 HTTP attempt 数 |
| `maxStorageBytes` | `134217728` | 追踪文件的最大字节数 |

所有配置项都必须是正的安全整数。修改采集字节上限或数量上限后需要重启插件所在的 DSH Web；修改保留时间可以直接通过设置页面生效。

## 脱敏与隐私

数据写入磁盘前会进行通用脱敏，包括：

- 常见凭据请求头；
- URL 查询参数中的凭据；
- 常见敏感 JSON 字段；
- 文本和 SSE 数据中可识别的凭据赋值；
- Google-compatible 的 API key 请求头。

脱敏只是防御措施，不是数据防泄漏边界。提示词、工具定义、模型输出、自定义请求头和业务 Payload 仍然可能包含隐私或敏感业务数据。请保护 `$DSH_HOME`，使用较短的保留时间，并在不再需要时通过请求追踪页面清空数据。

## 支持的查看内容

`对话阅览`直接基于已经脱敏的请求体和响应体生成，不会创建第二份持久化格式。已识别的内容包括：

- OpenAI Chat Completions 的 messages、最终响应、流式文本/推理增量和流式工具参数；
- OpenAI Responses 的 input/output items、文本增量、推理摘要、function call/result；
- Anthropic 的 system/messages、thinking、tool use/result 和流式 content block；
- 常见 Gemini-compatible 的 contents、candidates、文本/思考 parts、function call/response。

无法识别的 Payload 会保留在 `接口数据` 中，原始 JSON/SSE 和格式化数据仍然可以查看。

## 限制

- 只有在 DSH 执行 `llm/stream` 时调用 `globalThis.fetch` 的传输会被捕获；如果未来适配器使用其他 HTTP 客户端，需要额外的观察接入点。
- Body 从克隆后的流中读取，并受配置的字节上限约束。调用方可能已经收到响应后，追踪记录才完成写入。
- 请求追踪是官方轨迹的增强视图，不是 Session event，不会进入 Session 导出或 fork 历史。
- 清空操作作用于所有会话，因为所有请求共享一个有边界的插件存储。

## 开发

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm run build
pnpm pack
```

`package.json` 中的依赖版本全部固定。构建产物写入 `lib/`，该目录由 Git 忽略。项目采用 [MIT License](LICENSE)。
