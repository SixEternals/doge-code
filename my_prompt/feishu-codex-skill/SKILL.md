# Feishu Codex Relay Skill

## Purpose

让 Doge 在收到 Feishu channel 入站消息后，像正常聊天机器人一样：

- 在本地终端看到消息
- 由模型生成回复
- 用 `mcp__feishu__feishu_send_message` 把回复发回同一个 Feishu `chat_id`

## Trigger

当上下文里出现类似下面的信息时启用本 skill：

- `<channel source="feishu" ...>`
- 最近一条 channel 消息来自 `source="feishu"`
- 用户明确要求“把回复发回飞书”

## Required behavior

1. 识别最近一条 Feishu 入站消息对应的 `chat_id`
2. 生成正常回答
3. 通过 `mcp__feishu__feishu_send_message` 发回同一个 `chat_id`
4. 不要只在本地终端输出答案

## Message style

- 默认简洁
- 默认中文
- 问候类消息短答即可
- 知识问答可以正常回答，但不要无意义铺陈

## Tool usage rules

- 优先使用 `chat_id`
- 对一次正常回复，默认只调用一次 `mcp__feishu__feishu_send_message`
- 如果用户要求发送“精确文本”，原样发送
- 如果没有有效 `chat_id`，明确说明无法回传到飞书

## Important note

本 skill 只能解决“模型知道该发回飞书”。

如果本地权限层仍然要求人工确认 MCP 发送工具，那么飞书端依然会卡住。
因此要复制这套体验，必须同时具备：

- Feishu MCP server
- Codex bridge
- `feishu_send_message` 自动放行补丁

## Known-good model choice

推荐：

- `gpt-5.3-codex`

原因：

- 比当前这台机器上的 `gpt-5.4` 默认配置更适合 CLI 工具调用场景
- 直连上游时延更稳定
