# Feishu 权限问题修复说明

这份说明只讲一件事：

为什么之前飞书能把消息送进 Doge，但 Doge 经常卡在本地权限确认，导致消息回不去飞书；以及这次是怎么把它拆开解决的。

## 1. 原始问题

实际遇到的是三类不同问题混在一起：

1. 模型收到了飞书消息，但只在本地终端回答，没有回发飞书
2. 模型尝试调用 `feishu_send_message`，但被 Doge 权限系统拦住，终端弹确认框
3. 用户人在飞书里，根本看不到终端确认框，所以流程卡死

后面又发现一层更麻烦的问题：

4. 当前机器是 `root`，而项目默认禁止 `root` 使用 `--dangerously-skip-permissions`

所以不能只靠 prompt，要同时改三层。

## 2. 第一层：让模型明确“必须回到飞书”

修改文件：

1. `src/utils/feishuChannel/mcpServer.ts`

做法：

1. 给 Feishu MCP Server 增加 `instructions`
2. 明确要求模型在收到 `source="feishu"` 的 channel 消息后：
   - 调用 `feishu_send_message`
   - 使用同一个 `chat_id`
   - 不要只在本地终端回答

作用：

1. 把“回飞书”从一种倾向，变成明确指令

## 3. 第二层：对 `feishu_send_message` 单点放行

修改文件：

1. `src/utils/permissions/permissions.ts`
2. `src/utils/feishuChannel/setup.ts`
3. `src/main.tsx`

做法分两步。

### 3.1 运行时自动放行

在 `permissions.ts` 里新增：

1. `shouldAutoAllowFeishuSendTool()`

判断条件：

1. 工具名是 `feishu_send_message`
2. 或 MCP 全名是 `mcp__feishu__feishu_send_message`
3. 输入里有有效的 `text`
4. 输入里有 `chat_id` 或 `receive_id`

满足时直接返回 `allow`。

作用：

1. 避免飞书回复再次卡在终端确认框

### 3.2 启动时直接加入 allowedTools

在 `setupFeishuChannelMCP()` 里返回：

1. `allowedTools: ['mcp__feishu__feishu_send_message']`

然后在 `main.tsx` 自动启用 Feishu MCP 时，把这组 `allowedTools` 注入启动流程。

作用：

1. 不只依赖运行时判断
2. 就算自动判断偶发没命中，Feishu 回消息也仍然是显式允许的

这是最关键的一层。

## 4. 第三层：把权限请求发去飞书审批

单点放行能解决“飞书回消息”。

但如果命中的不是 `feishu_send_message`，比如别的工具需要权限，还是会弹本地确认框。所以又补了 channel permission relay。

修改文件：

1. `src/utils/feishuChannel/mcpServer.ts`
2. `src/hooks/toolPermission/handlers/interactiveHandler.ts`
3. `src/hooks/useCanUseTool.tsx`

做法：

1. Feishu MCP Server 声明 `claude/channel/permission`
2. 当 Doge 打开权限请求时，通过
   `notifications/claude/channel/permission_request`
   把请求发给 Feishu MCP
3. Feishu MCP 把它发成普通飞书文本：

```text
权限请求：<tool_name>
<description>
参数：<input_preview>
回复 yes abcde 允许，或回复 no abcde 拒绝。
```

4. 用户在飞书里回复：

```text
yes abcde
```

或：

```text
no abcde
```

5. Feishu MCP 用 `PERMISSION_REPLY_RE` 解析，再发回
   `notifications/claude/channel/permission`

### 这次额外修过的一个 bug

最开始 relay 代码虽然写了，但 `useCanUseTool.tsx` 传 `channelCallbacks` 时只认：

1. `feature('KAIROS')`
2. `feature('KAIROS_CHANNELS')`

没有把 Doge 自己的 `isDogeChannelSupportEnabled()` 算进去。

结果就是：

1. Feishu permission relay 后半段在
   `interactiveHandler.ts`
   里
2. 但前半段根本没人触发

后面补上了这个条件，Feishu channel 才真正能走这条权限 relay。

## 5. 第四层：允许 root 直接开 bypass

如果你的目标不是“在飞书里审批”，而是“根本不想审批”，那还差最后一层。

默认项目会在 `src/setup.ts` 里拦住：

```text
--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons
```

因为当前机器一直是 `root`，所以这条限制会让：

```bash
doge --feishu --dangerously-skip-permissions --permission-mode bypassPermissions
```

直接失败。

处理方式：

1. 删除 `src/setup.ts` 里这段 root 检查
2. 保留其他逻辑不动

改完后，`root` 也可以直接启动：

```bash
doge --feishu --dangerously-skip-permissions --permission-mode bypassPermissions
```

这就是“完全不需要批准”的版本。

## 6. 最终实际形成了三档方案

### 方案 A：最稳的默认方案

```bash
doge bridge
doge --feishu
```

特点：

1. Feishu 回消息默认不再弹框
2. 其他权限请求尽量走飞书 relay

### 方案 B：飞书内审批方案

```bash
doge bridge
doge --feishu
```

配合飞书里回复：

```text
yes abcde
```

特点：

1. 不用盯终端
2. 适合仍然保留部分权限控制

### 方案 C：彻底不审批方案

```bash
doge bridge
doge --feishu --dangerously-skip-permissions --permission-mode bypassPermissions
```

特点：

1. 最省事
2. 风险也最大
3. 只适合你明确接受本地所有工具都默认放行

## 7. 一句话总结

这次不是只改了一句 prompt，而是同时做了：

1. 模型侧强制回飞书
2. `feishu_send_message` 单点放行
3. 飞书内权限 relay
4. root 下 bypass 限制删除

少任何一层，体验都会不完整。
