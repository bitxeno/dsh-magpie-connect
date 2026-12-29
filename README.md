# dsh-magpie-connect

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

把 Magpie 网关上的模型接进 DeepSeek Harness（DSH）的模型选择器。

装好之后，你就能在 DSH 里直接选用网关提供的模型，不需要额外跑进程，也不用配代理。

<p align="center">
  <img src="docs/image/screenshot-settings.png" alt="Magpie 网关设置页" width="50%">
</p>

## 功能

- **模型接入** — 自动同步 Magpie 网关的模型目录，支持图片输入和思考档位，可自由选择要显示的模型。
- **网页搜索** — 在设置页一键把 DSH 的网页搜索切到 Magpie，默认跟随 Magpie 的搜索配置，也可指定模型。
- **MCP 服务（可选，默认关闭）** — 把 Magpie 资源库中的 MCP 工具接入 DSH；工具较多时自动按需加载。可屏蔽 `get_skill`，改用本地技能。
- **技能同步** — 把 Magpie 资源库里的技能同步到本地，可选择 DSH 专用目录或全局技能目录；只更新未改动过的副本，支持启动时自动检查更新。
- **路由浮窗** — 输入框右侧的 Magpie 图标可查看当前会话的路由、账号用量与耗时。

## 安装

```sh
dsh plugin --profile web add dsh-magpie-connect
```

安装后重启 `dsh web`。

已有安装用同一条命令即可更新到最新版本。

**需要**：DSH 的 web profile、Node.js ≥ 20、能访问网关。

## 使用

### 第一步：连接网关

打开 **设置 → Magpie 网关**，填写 **API 地址**（需带版本号，默认 `http://127.0.0.1:3425/v1`）和 **API Key**，点「保存」，再点「测试连接」确认能通。Key 保存后不再回显，留空表示沿用已保存的值。

### 第二步：选择模型

点 **获取可用模型**，勾选要显示的模型后点「应用选择」。模型列表是白名单：不想要的点行末「删除」，改动会自动保存；点「恢复默认模型」可回到使用网关完整目录。

### 第三步：网页搜索（可选）

在 **设置 → Magpie 网关 → 网页搜索** 中勾选 **将 DSH 网页搜索切换到 Magpie**。搜索方式可跟随 Magpie 自身的搜索配置，也可指定一个 Magpie 模型；修改后点「保存搜索设置」，点「测试搜索」可验证。

### 第四步：MCP 服务（可选）

在 **设置 → Magpie 网关 → MCP 服务** 中勾选 **在 DSH 中启用 Magpie MCP Hub** 并保存，模型即可调用 Magpie 资源库里的 MCP 工具。默认关闭，取消勾选即可停用。

- 勾选 **屏蔽 get_skill 工具** 后，模型会改用 DSH 本地技能，不再读取 Magpie 的 `get_skill`。
- 点 **测试 MCP** 可先验证 Hub 是否可达。

### 第五步：技能同步（可选）

在 **设置 → Magpie 网关 → 技能同步** 中点 **立即同步**，把 Magpie 资源库里的技能拉到本地。

- **保存位置**：默认 DSH 专用目录 `$DSH_HOME/skills`（默认 `~/.dsh/skills`）；也可切换为全局技能目录 `~/.agents/skills`，macOS、Linux、Windows 均按当前用户主目录解析。
- **只更新 Magpie 拉取且未改动过的副本**：你自己安装的技能、符号链接和本地修改过的技能都会保留，并在结果里提示。
- **失败不影响现有技能**：下载或校验失败时不会写入或删除任何技能。
- **启动时检查更新**：勾选后会在 DSH 启动时自动同步，默认关闭。

切换保存位置不会移动旧目录里的技能；若旧 DSH 目录里有同名副本，仍会优先被 DSH 读取，请按需清理。

## 常见问题

**模型选择器是空的？**

先确认地址和 Key 都填了并且已经保存，再点「测试连接」。最常见的原因是地址缺了版本段
（比如填成 `http://127.0.0.1:3425`，而应该是 `http://127.0.0.1:3425/v1`）。

**删掉的模型怎么加回来？**

点「获取可用模型」，在弹窗里勾上它再「应用选择」。弹窗列出的是网关当前提供的全部
模型，勾选会**替换**整份列表——只想保留某几个，就只勾那几个。

**网关新加了模型，为什么列表里没有？**

模型列表是白名单：新模型需要你在「获取可用模型」里勾选并应用后才会出现。

**网关下架了某个模型，列表里为什么还显示？**

点一次「获取可用模型」，本地目录就会同步成网关当前目录。如果它仍显示，看列表下方是否报了网关错误。

**页面提示「未配置」？**

地址和 Key 缺任意一项都会这样——此时选择器是空的，调用也会直接失败并给出提示。

**发图失败？**

只有网关声明支持图片的模型才能收图；给纯文本模型发图会直接报错。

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
