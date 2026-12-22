# dsh-magpie-connect

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

把 Magpie 网关上的模型接进 DeepSeek Harness（DSH）的模型选择器。

装好之后，你就能在 DSH 里直接选用网关提供的模型，不需要额外跑进程，也不用配代理。

<p align="center">
  <img src="docs/image/screenshot-settings.png" alt="Magpie 网关设置页" width="50%">
</p>

## 功能

- **模型自动同步** — 网关列出的模型全部进入 DSH 模型选择器，想显示哪些由你决定。
- **图片识别** — 网关声明支持图片的模型可以直接发图。
- **思考档位** — 网关支持的思考档位（含 `none`、`ultra`）原样出现在选择器里。
- **网页搜索切换** — 注册为 DSH 的独立搜索提供方（复用已保存的网关地址与 API Key），在设置页一键切换 DSH 的 `web_search` 到 Magpie；默认沿用 Magpie 自身的代搜模型或 Search API 配置（无需在资源库开启 MCP 路由），也支持指定 Magpie 模型（Messages API）并随时在页面切换，无需手改 `cordis.patch.yml`。
- **MCP 服务接入（可选，默认关闭）** — 在设置页勾选后，把 Magpie 的 MCP Hub（`/mcp/magpie/hub`：网页搜索、浏览器、图像等工具，以及资源库中勾选的服务）接入 DSH，作为 `mcp__magpie__<tool>` 原生工具供模型调用。**默认不启动**：只有勾选并保存后才会建立连接，复用上方已保存的地址与 Key，取消勾选即时注销；卡片与网页搜索、界面增强一样可收缩/展开。
- **路由浮窗** — 输入框右侧的 Magpie 图标，桌面悬停（手机端点按）即显示网关路由的压缩视图：当前会话最近一次请求走了哪条路由、命中/避开了哪些账号/模型及耗时；无会话时回退显示整份 trace 里最新的一条路由。数据由插件在 Host 侧用已保存的 Key 读取（`/api/magpie-trace`，聚合网关的 `/v1/magpie/quotas`、`/v1/magpie/concurrency`、`/v1/magpie/route` 与 Web 的 `/api/gateway/trace`），浏览器不接触 Key；账号持有人只以首字符形式出现在页面上。

## 安装

```sh
dsh plugin --profile web add dsh-magpie-connect
```

安装后重启 `dsh web`。

已有安装用同一条命令即可更新到最新版本。

**需要**：DSH 的 web profile、Node.js ≥ 20、能访问网关。

## 使用

### 第一步：填网关地址和 Key

打开 **设置 → Magpie 网关**，填两项：

- **API 地址** — 网关地址，**要带版本号**（默认 `http://127.0.0.1:3425/v1`）。
- **API Key** — 网关凭据，必填。

点「保存」，再点「测试连接」确认能通。Key 保存后不再回显，留空表示沿用已保存的值。地址必须带版本段（如 `/v1`）；网关升级到 `/v2`、`/v3` 时改这一个字符串即可。

### 第二步：选择要显示的模型

点 **获取可用模型**，在弹窗里勾选想要的模型，再点「应用选择」。弹窗支持搜索、全选、取消全选，查询用的是当前填的地址和 Key（不必先保存）。

模型列表是**白名单**：列表里有什么，选择器就提供什么。不想要的模型点行末「删除」即可移除；想加回来或加入网关新上架的模型，再到弹窗里勾选并应用。删除和增删都**自动保存**，不用点任何按钮。「恢复默认模型」会清空列表，回到「直接使用网关完整目录」（注意：列表为空 `[]` 表示一个模型都不提供，和「继承网关目录」不同）。

「获取可用模型」会同步本地目录：网关已下架的模型会随之消失；读取失败时保留本地缓存，不会误清空。行末的 `内置快照` 标签表示这条来自插件的兜底快照，不是网关当前列表。

### 第三步：切换网页搜索到 Magpie（可选）

在 **设置 → Magpie 网关 → 网页搜索** 中勾选 **将 DSH 网页搜索切换到 Magpie** 即可（复用已保存的地址和 Key，不覆盖 DSH 内置配置；取消勾选恢复自动选择）。

搜索方式有两种：**跟随 Magpie 网关搜索设置（默认）** 直接沿用 Magpie 自身的配置；**指定 Magpie 模型（Messages API）** 可随时从网关模型列表切换搜索模型。切换方式或模型后点「保存搜索设置」生效，点「测试搜索」可即时验证。

### 第四步：接入 Magpie MCP 服务（可选）

Magpie 网关把资源库里的 MCP 服务聚合成一个 MCP 服务器。在 **设置 → Magpie 网关 → MCP 服务** 中勾选 **在 DSH 中启用 Magpie MCP Hub** 并保存，插件就会通过 DSH 的 `ctx.tools` 把这些工具接进来。

- **默认不启动**：不勾选就不会发起 MCP 连接；勾选并保存后建立连接，取消勾选即时注销。
- **按需加载**：优先请求 agent 地址 `/mcp/magpie/hub/dsh`，Magpie 新版（v0.1.4808 起）直接返回按需工具集（`find_tools` / `call_tool` / `run_code`）；旧版或该地址为空时回退到 `/mcp/magpie/hub`，工具超过 10 个时由插件按需加载。可用 `mcpAgent: all` 强制走全应用地址。
- **复用凭据**：使用上方已保存的地址与 Key，改动后自动重刷工具集，无需重启。
- **测试 MCP**：点「测试 MCP」探测与正式注册相同的地址，不保存也不注册工具。

勾选并保存后卡片标题显示 **已开启**，正文显示已注册工具数或按需加载状态；点 **测试 MCP** 可先验证连通性。

## 常见问题

**模型选择器是空的？**

先确认地址和 Key 都填了并且已经保存，再点「测试连接」。最常见的原因是地址缺了版本段
（比如填成 `http://127.0.0.1:3425`，而应该是 `http://127.0.0.1:3425/v1`）。

**删掉的模型怎么加回来？**

点「获取可用模型」，在弹窗里勾上它再「应用选择」。弹窗列出的是网关当前提供的全部
模型，勾选会**替换**整份列表——只想保留某几个，就只勾那几个。

**网关新加了模型，为什么列表里没有？**

白名单语义：新模型需要你在「获取可用模型」里勾选并应用后才会出现。

**从旧版本升级，我原来的删除记录还在吗？**

在。首次启动会自动把旧的 `hiddenModels`（黑名单）换算成 `enabledModels`（白名单），
只执行一次。若升级时网关不可达、算不出旧列表，则退回「继承网关目录」，不会误删你能用的模型。

> 配置文件位置：从 0.5.0 起写在 `$DSH_HOME/storages/magpie-connect/settings.json`
>（默认 `~/.dsh/storages/magpie-connect/settings.json`）。老版本的
> `~/.dsh-magpie-connect/settings.json` **不迁移、不删除**，只做只读兼容——升级后不改任何文件；
> 你第一次在设置页保存（或删除模型触发自动保存）时，新配置才会写入新位置，同时清掉旧文件。

**为什么我删掉的模型又出现了？**

不应该再出现：删除记录会原样保存（网关某轮没列出它也不会被忘掉），而「获取可用模型」
只改动它这次列出的模型。如果你在**旧版本**上删过模型，那份删除记录可能已被旧逻辑丢掉，
升级后重新删一次即可。

**网关下架了某个模型，列表里为什么还显示？**

现在不会了：点一次「获取可用模型」，本地目录就会同步成网关当前目录，下架的模型随之消失。
如果它仍显示，说明本地目录还停在旧快照上——看列表下方是否报了网关错误。

**改了网关地址，模型列表没变？**

保存后列表会重新拉取。如果新网关暂时不通，会先用本地缓存。

**页面提示「未配置」？**

地址和 Key 缺任意一项都会这样——此时选择器是空的，调用也会直接失败并给出提示。

**发图失败？**

只有网关声明支持图片的模型才能收图。如果给纯文本模型发图，会直接报错而不是静默丢弃。
另外，图片需要通过 harness 的附件服务读取，在没有该服务的组合里也会失败。

## 进阶用法

### 用配置文件代替设置页

除了设置页，也可以在 profile 的 `cordis.patch.yml` 里配置：

```yaml
- id: dsh-magpie-connect
  name: 'dsh-magpie-connect'
  config:
    providerId: dsh-magpie-connect
    displayName: Magpie
    baseUrl: http://127.0.0.1:3425/v1   # 带版本号的完整地址
    apiKey: not-needed           # 网关通常不校验，但必须非空
    refreshSeconds: 300
    maxRetries: 2
    timeoutMs: 300000
    firstEventTimeoutMs: 90000
    idleTimeoutMs: 60000
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `providerId` | `dsh-magpie-connect` | 注册到 DSH 的 provider 名称。 |
| `displayName` | `Magpie` | 模型选择器里的分组名。 |
| `baseUrl` | `http://127.0.0.1:3425/v1` | 带版本号的 API 地址。 |
| `apiKey` | `''`（未配置） | 网关凭据。必填，即使网关不校验——地址有默认值，Key 没有。 |
| `dataDir` | `$DSH_HOME/storages/magpie-connect` | 状态目录（状态快照、设置文件、模型缓存）。默认 `~/.dsh/storages/magpie-connect`；显式指定后不会读写旧目录。 |
| `refreshSeconds` | `300` | 模型目录刷新间隔（秒）。 |
| `maxRetries` | `2` | 遇到 429/5xx 时的连接重试次数。 |
| `timeoutMs` | `300000` | 单次请求的总超时（毫秒）。 |
| `firstEventTimeoutMs` | `90000` | 等待首个上游事件的超时（毫秒）。 |
| `idleTimeoutMs` | `60000` | 上游事件之间的静默超时（毫秒）。 |
| `searchMode` | `'mcp'` | 网页搜索方式：`'mcp'` 沿用 Magpie 自身的代搜模型或 Search API（内置 `/mcp/magpie/web-search`，无需开启资源库 MCP 路由），`'model'` 通过 `/messages` 调用指定模型搜索。 |
| `searchModel` | `''` | `'model'` 搜索模式下使用的 Magpie 模型 ID。 |
| `searchMaxUses` | `5` | `'model'` 搜索模式下单次请求最大 `web_search` 使用次数（1–20）。 |
| `searchTimeoutMs` | `120000` | 单次网页搜索请求的总超时（毫秒）。 |
| `mcpToolCallTimeoutMs` | `120000` | 接入 DSH 的 Magpie MCP Hub 的单次工具调用超时（毫秒）。 |
| `mcpAgent` | `''` | Hub URL 里的 agent 段。**本地网关**下默认用 `dsh`（Magpie 内置的 DSH agent，资源库显示为 DeepSeek Harness），从而由 Magpie 自己按需加载；填其它 id 可改用别的 agent。**远程网关**下忽略此项，固定走全应用地址。 |

优先级：设置页 > `cordis.patch.yml` > 默认值。设置页只覆盖你保存过的字段。

### 工作原理

```
DSH 会话
   │  harness 数据块（block-start / text-delta / usage / finish …）
   ▼
MagpieAdapter（注册为 DSH 的 LlmAdapter）
   │  pi-ai openai-completions 流（默认）/
   │      openai-responses 流（仅支持 responses 的模型）
   ▼
http://127.0.0.1:3425/v1  ← 按 native_endpoints 选择 chat/completions 或 responses
```

- **模型目录** — 全量接入网关 `GET {baseUrl}/models`，不做付费过滤；磁盘缓存加编译期
  静态快照兜底，网关宕机时选择器仍可用。暴露集合一旦变化（隐藏/显示、换网关地址、
  刷新后模型增删），会发出 `llm/adapters-updated` 让浏览器重读缓存——否则选择器会
  一直显示旧列表直到下次重启。
- **思考档位** — 有档位阶梯的模型进入选择器；没有阶梯但可思考的模型保持可思考
  （显式档位直通网关）；`none` 关闭思考，`ultra` 直通网关，不在本地截断。
- **图片** — 带图的请求经 harness 附件服务取字节后上行；文本模型收到图片会直接
  失败（harness 已按模型声明的输入类型做过门控）。
- **输出预算** — 模型目录保留网关声明的最大输出能力；每次请求的默认输出预算沿用
  Magpie 的 DSH 策略，为上下文和压缩保留空间。例如 500,000 上下文、393,216 最大
  输出的模型默认预留 184,464 输出。显式设置的请求输出预算保持原值，读图能力不变。
- **容错** — 启动即注册，目录在后台预热；静默挂起会被看门狗快速判为超时；
  上游截断如实上报，不做自动续写。

运行状态快照写在 `<dataDir>/adapter-status.json`（默认 `~/.dsh/storages/magpie-connect/adapter-status.json`），设置与缓存在同一目录。

## 开发

```sh
pnpm install
pnpm run check          # 类型检查 + 测试 + 构建
pnpm run deploy:local   # 构建并同步到 web profile
```

`lib/` 是提交进仓库的构建产物，所以 profile 安装时不需要现场构建。

发布由 `.github/workflows/release.yml` 负责：把 `package.json` 和
`dsh.plugin.json` 的版本号改成一致后提交推送，流水线会打 tag、建 GitHub Release
并发布到 npm。版本号带 `-`（如 `0.3.0-rc.1`）时自动标记为预发布。

## 许可证

[MITNC-1.0](https://github.com/the-shop/mitnc)
