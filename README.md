# Doge Code

> Claude Code 的一个 Fork。不是官方正史，而是平行世界番外篇；不是萌豚整活仓库，而是“认真修、顺手发癫一点点”的工程分支。

[![Fork](https://img.shields.io/badge/Fork-Claude%20Code-f59e0b)](README.md)
[![Status](https://img.shields.io/badge/status-restored%20%2B%20modded-10b981)](README.md)
[![Runtime](https://img.shields.io/badge/runtime-Bun%20%2B%20Node-3b82f6)](README.md)
[![Config](https://img.shields.io/badge/config-~%2F.doge-8b5cf6)](README.md)
[![License](https://img.shields.io/badge/license-see%20upstream%20notice-lightgrey)](README.md)
[![Issues](https://img.shields.io/badge/issues-welcome-ef4444)](README.md)

![Preview](preview.png)

## 这是什么

[`Doge Code`](README.md) 基于一份还原后的 [`Claude Code`](README.md) 源码树继续修改而来。

可以把它理解为：

- 基底仍然是“通过 source map 逆向还原 + 缺失模块补齐”得到的可运行代码树
- 但在此之上，加入了这个 Fork 自己的目标和行为调整
- 目标不是“100% 忠于上游”，而是“让它更适合折腾、适合代理转接、适合自定义模型接入”

如果用 ACG 比喻，大概属于：

- 原作：[`Claude Code`](README.md)
- 本作：[`Doge Code`](README.md)
- 定位：不是官方 BD 修正集，而是高强度民间魔改但努力保持剧情逻辑自洽的外传 OVA

## 当前定位

这个仓库当前强调的是以下方向：

- 支持自定义 Anthropic 兼容接口地址
- 支持自定义 API Key
- 支持自定义模型与模型列表管理
- 尽量把自定义接入数据收口到 [`~/.doge`](README.md) 路径体系
- 在保留 CLI/TUI 主体结构的前提下，降低对官方登录流的绑定

换句话说，它现在更像一个“可自托管 / 可代理 / 可转接”的 [`Claude Code`](README.md) 变体。

## 和原始还原仓库的关系

这个仓库**不是**上游官方源码仓库，也**不是** pristine 状态的 Claude Code。

它有两层历史：

1. 第一层：还原后的源码树
2. 第二层：基于该源码树继续进行的 Fork 改造

因此你会看到两类差异同时存在：

- 来自恢复过程的 shim、fallback、兼容层
- 来自 Doge Code 的主动魔改

这两类改动都是真实存在的，不建议把当前代码误判成“官方上游源码镜像”。

## 当前状态

- 该源码树已经可以在本地开发流程中恢复并运行
- [`bun install`](README.md) 可用于安装依赖
- [`bun run dev`](README.md) 可用于启动恢复后的 CLI/TUI
- [`bun run version`](README.md) 可用于输出当前版本信息
- 项目已被继续改造成 [`Doge Code`](README.md) 分支，部分行为和 UI 已不再与原始 Claude Code 一致
- 部分区域仍保留恢复期 fallback，因此行为可能与上游实现不同

## 为什么会有这个仓库

因为 source map 并不能召唤完整原仓库，最多只能说“把灵魂碎片召回来一部分”。

常见缺口包括：

- 类型专用文件缺失
- 构建产物和中间文件缺失
- 私有包包装层无法恢复
- 原生绑定无法恢复
- 动态导入资源不完整

因此这个仓库的目标从一开始就不是考古式供奉，而是：

- 先恢复到可运行
- 再恢复到可维护
- 最后在能跑的基础上，按需求继续 Fork

简而言之：

> 先让它活，再让它能打，再让它变成狗。

## 运行方式

环境要求：

- Bun 1.3.5 或更高版本
- Node.js 24 或更高版本

安装依赖：

```bash
bun install
```

运行 [`Doge Code`](README.md) CLI：

```bash
bun run dev
```

输出版本号：

```bash
bun run version
```

### 用 Copilot / GitHub Models 作为上游（本地桥接）

`Doge Code` 登录页的自定义接口需要 Anthropic 兼容的 `.../v1/messages`。  
如果你想复用本机已有的 GitHub / Copilot 能力，可以先本地起一个桥接服务。

当前桥接支持两条上游路径：

- `github-models`：当你提供了可用的 `GITHUB_TOKEN`
- `copilot-cli`：当 GitHub Models token 不可用时，自动回退到本机已登录的 `copilot` CLI
- 启动脚本会自动补上 loopback `NO_PROXY/no_proxy`，通常不需要再手工 export

```bash
# 如果你有 GitHub Models 可用 PAT，可以显式提供
# export GITHUB_TOKEN=ghp_xxx_or_github_pat_with_models_read
# export GITHUB_MODEL=openai/gpt-5

# 没有可用 PAT 也可以直接启动；bridge 会尝试回退到本机 copilot CLI
bun run bridge:github-models
```

然后在 `Doge Code` 的 `/login` 自定义接口里填写：

- Base URL: `http://127.0.0.1:8787`
- API Key: 任意非空字符串（桥接层不使用该值，仅满足 UI 校验）
- Model: `openai/gpt-5`

可选自检：

```bash
curl --noproxy '*' http://127.0.0.1:8787/healthz
```

如果 bridge 走的是本机 Copilot CLI，健康检查通常会包含类似字段：

- `backend: "copilot-cli"`
- `defaultModel: "gpt-5.3-codex"`

补充说明：

- `bun run dev` 和 `bun run start` 现在会自动把 `127.0.0.1,localhost,::1` 加入 `NO_PROXY/no_proxy`
- 这样在系统开着全局代理时，Doge 访问本地 `127.0.0.1:8787` 不会再被错误转发到代理
- 这是为本地桥接场景加的兼容处理；不会影响正常的非 loopback 网络请求

### 接入飞书

`Doge Code` 现在可以把飞书作为一个本地 MCP channel 接进来，复用现有的 `notifications/claude/channel` 通道，不需要你额外起公网 webhook。

飞书侧建议按这个方式配置：

- 创建企业自建应用
- 开启机器人能力
- 开启长连接模式（WebSocket / Long Connection）
- 订阅事件 `im.message.receive_v1`
- 把应用发布到你需要收消息的租户

本地环境变量：

```bash
export DOGE_FEISHU_APP_ID=cli_xxx
export DOGE_FEISHU_APP_SECRET=xxx

# 可选。国际版 Lark 用 lark；默认走飞书域名
# export DOGE_FEISHU_DOMAIN=lark

# 可选。排查连通性时打开 SDK 日志
# export DOGE_FEISHU_DEBUG=1
```

启动方式：

```bash
bun install
bun run dev --channels server:feishu
```

说明：

- 只要设置了 `DOGE_FEISHU_APP_ID` 和 `DOGE_FEISHU_APP_SECRET`，Doge 会自动把本地 `feishu` MCP server 注入当前会话
- `--channels server:feishu` 用来显式允许这个 channel 在当前 session 推送入站消息
- 入站飞书消息会被包装成 `<channel source="feishu" ...>` 喂给模型
- 模型如果要回消息，会调用 `feishu_send_message`

单独排查 Feishu MCP：

```bash
bun run feishu:mcp
```

## 说明与免责声明

- 本仓库是 [`Claude Code`](README.md) 的 Fork：[`Doge Code`](README.md)
- 它包含恢复期代码与后续 Fork 改动，不代表官方立场
- 如果某些行为看起来“很像官方，但又不完全像”，那通常不是你看错了，而是这确实是恢复版 + 魔改版的叠加态
- 如果某些文案偶尔带一点 ACG 味，那是彩蛋，不是类型系统坏掉了（至少不全是）
