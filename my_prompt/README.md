# Feishu + Doge + Codex Bundle

这套目录不是单纯“写几句提示词”。

要做到你现在机器上的同样效果，实际上有三层同时生效：

1. 模型层
   使用 Codex bridge，把 Doge 的 Anthropic `v1/messages` 请求转给可用的 Codex/chat-completions 上游。

2. Prompt / Skill 层
   让模型在收到 Feishu channel 入站消息后，优先调用 `mcp__feishu__feishu_send_message` 回到同一个 `chat_id`，而不是只在终端里回答。

3. 本地权限层
   自动放行 `feishu_send_message`，否则模型虽然会决定“发回飞书”，但 Doge 会在终端弹确认框，飞书端永远看不到这一步。

这次真正落地到代码里的关键点是：

- Codex bridge:
  [src/dev/codex-chat-anthropic-bridge.ts](/root/code1/others/doge-code/src/dev/codex-chat-anthropic-bridge.ts)
- 启动脚本:
  [package.json](/root/code1/others/doge-code/package.json)
- Feishu MCP server:
  [src/utils/feishuChannel/mcpServer.ts](/root/code1/others/doge-code/src/utils/feishuChannel/mcpServer.ts)
- Feishu 发送自动放行:
  [src/utils/permissions/permissions.ts](/root/code1/others/doge-code/src/utils/permissions/permissions.ts)

目录说明：

- [feishu-codex-system-prompt.txt](/root/code1/others/doge-code/my_prompt/feishu-codex-system-prompt.txt)
  可直接复用的系统提示词
- [feishu-codex-skill/SKILL.md](/root/code1/others/doge-code/my_prompt/feishu-codex-skill/SKILL.md)
  更像“操作规约”的 skill 版本
- [feishu-codex-deploy.md](/root/code1/others/doge-code/my_prompt/feishu-codex-deploy.md)
  别的电脑按这份部署
- [feishu-permission-fix.md](/root/code1/others/doge-code/my_prompt/feishu-permission-fix.md)
  这次权限问题是怎么拆解并解决的

一句话总结：

只复制 prompt 不够。
想做到现在这种“飞书发来消息，Doge 收到后自动回到飞书，而且终端不再弹确认”，至少要同时复制这套提示词思路和这次代码改动。
