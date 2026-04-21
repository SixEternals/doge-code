# Feishu + Doge + Codex 部署手册

## 目标

做到和这台机器现在一样的效果：

- Feishu 发消息给 Doge
- Doge 在本地收到 channel 消息
- 模型回答
- 回答自动发回 Feishu
- 不再弹本地终端确认框

## 一、必须具备的代码改动

至少把下面这些改动带过去：

1. 新 bridge 文件
   [src/dev/codex-chat-anthropic-bridge.ts](/root/code1/others/doge-code/src/dev/codex-chat-anthropic-bridge.ts)

2. `package.json` 脚本
   [package.json](/root/code1/others/doge-code/package.json)
   关键是有：
   - `bridge:codex`

3. Feishu send 自动放行
   [src/utils/permissions/permissions.ts](/root/code1/others/doge-code/src/utils/permissions/permissions.ts)
   关键逻辑：
   - 对 `feishu_send_message` 自动 `allow`

只有 prompt，没有这些代码补丁，不会得到相同效果。

## 二、环境变量

### Feishu

```bash
export DOGE_FEISHU_APP_ID=cli_xxx
export DOGE_FEISHU_APP_SECRET=xxx
```

可选：

```bash
export DOGE_FEISHU_DOMAIN=lark
export DOGE_FEISHU_DEBUG=1
```

### Codex provider

如果对方机器也有 `~/.codex/config.toml` 和 `~/.codex/auth.json`，可以沿用。

如果没有，也可以直接指定：

```bash
export CODEX_BASE_URL=https://your-provider.example/v1
export OPENAI_API_KEY=xxx
```

默认推荐模型：

```bash
export CODEX_MODEL=gpt-5.3-codex
```

如果对方用的是本地 Codex 服务，不需要上游鉴权：

```bash
export CODEX_BASE_URL=http://127.0.0.1:8080/v1
export CODEX_REQUIRE_AUTH=false
```

## 三、启动顺序

### 1. 启 Codex bridge

```bash
cd /root/code1/others/doge-code
bun run bridge:codex
```

正常情况下会监听：

```bash
http://127.0.0.1:8787
```

如果端口占用：

```bash
CODEX_BRIDGE_PORT=8788 bun run bridge:codex
```

### 2. 启 Doge

```bash
cd /root/code1/others/doge-code
bun run dev -- --channels server:feishu
```

注意这里要带：

```bash
--channels server:feishu
```

## 三点五、推荐的 `doge` 命令包装

为了像 `codex` 一样直接启动，建议放一个全局命令：

- `doge`
  普通本地会话，不接 Feishu
- `doge --feishu`
  主实例，接 Feishu channel
- `doge bridge`
  启 Codex bridge

多开建议：

- 可以多开多个 `doge` 普通实例
- 带 Feishu 的实例最好只保留一个
- 否则多个实例可能同时收到同一条 Feishu 入站消息，导致重复回复

## 四、Doge 内部登录配置

在 `/login` 里使用自定义接口：

- Base URL: `http://127.0.0.1:8787`
- API Key: 任意非空字符串
- Model: `gpt-5.3-codex`

如果 bridge 端口不是 `8787`，这里也要对应修改。

## 五、推荐系统提示词

直接使用：

[feishu-codex-system-prompt.txt](/root/code1/others/doge-code/my_prompt/feishu-codex-system-prompt.txt)

如果对方环境支持 skill，也可以配合：

[feishu-codex-skill/SKILL.md](/root/code1/others/doge-code/my_prompt/feishu-codex-skill/SKILL.md)

## 六、验证步骤

### 最小验证

1. 在 Doge 终端输入：

```text
你好
```

应该能正常回答，不报 500，不长时间卡住。

2. 在飞书里给 bot 发：

```text
nihao
```

应该出现：

- Doge 终端看到入站消息
- Feishu 收到 Doge 回发

### 强制发消息验证

在 Doge 终端输入：

```text
不要在终端输出任何正文。只调用一次 mcp__feishu__feishu_send_message，使用最近一条 source="feishu" 的 channel 消息里的同一个 chat_id，发送文本：手动测试123。
```

预期：

- 不再弹本地确认框
- Feishu 直接收到 `手动测试123`

## 七、如果还弹确认框

说明自动放行补丁没带过去，或者没生效。

当前这台机器上保留了一个开关：

```bash
DOGE_FEISHU_AUTO_APPROVE_SEND=0
```

如果设置了它，会重新恢复人工确认。

## 八、当前这台机器的已知稳定组合

- Doge repo: 当前工作区版本
- Feishu channel: 本地 MCP server
- Bridge: `bridge:codex`
- 上游 provider: `~/.codex/config.toml` 指向的 provider
- 默认模型: `gpt-5.3-codex`
- Feishu 回发: 自动放行
