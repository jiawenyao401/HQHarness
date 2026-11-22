# 自主执行审批策略

HQHarness 基于 Harness 0.2.0-rc.2 增加 `always`：审批请求自动返回 `allowed-once`，无需调用用户审批回答器。取消信号优先，`approval/asked` / `approval/decided` 审计事件仍成对保留。`ask`、`never` 和默认策略保持原有行为。

在对话输入区的访问模式菜单选择“自主执行（全部通过）”。该预设组合 `danger-full-access` 文件模式和 `always` 审批策略；设置中的权限模式可以指定新会话默认值。已有会话通过自己的持久化策略事件保留选择。

审批词汇由 `@deepseek-ai/dsh-user-approval` 补丁扩展，包含运行时、重复打包的 invariant 入口、源码投影和公开类型。`@deepseek-ai/dsh-permission-presets` 补丁允许投影保存 `always`。Desktop 在 `build/dsh-desktop.patch.yml` 配置新预设；权限客户端补丁为现有选择器补充中英文标签及声明。

回归：`test/approval-always.test.mjs` 验证三种策略、审计配对、取消、非法值、无回答器和 turn 边界；`test/approval-always-runtime.test.mjs` 启动真实 Harness，验证预设目录、策略切换、审批决定和权限投影。安装后通过 patch-package 重放，无需手改安装目录。

上游原生支持 `always` 且能完整保存、恢复和展示后，移除这三个兼容补丁，保留 Desktop 的预设配置和行为测试。升级时应重新验证所有导出入口与投影 schema，不能仅修改补丁上下文。
