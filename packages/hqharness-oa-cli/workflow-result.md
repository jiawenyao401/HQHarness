
## 完成反馈：返回对应表单链接

### 当前可办理流程

本节规定本产品的办理范围；适配 huaqing-cli 的完整 Skill 维护在 [xasp 的 OA Skill 目录](https://github.com/hqzyai/xasp/tree/c57535f/skill/huaqing-cli)，四类范围见其中的 [`oa-workflow/SKILL.md`](https://github.com/hqzyai/xasp/blob/c57535f/skill/huaqing-cli/oa-workflow/SKILL.md#L8)。前文和引用文档描述的通用工具能力不能扩大此范围。只有以下四类流程可通过本 Skill 新建或填写草稿：

| 流程 | 办理方式 |
| --- | --- |
| 差旅报销 | 默认按普通差旅处理，走 `oa.expense.draft` 和专用差旅报销 Skill。同批材料的多段行程和匹配发票写进同一张草稿。 |
| 往返居住地报销 | 走 `oa.expense.home.draft` 和专用往返居住地报销 Skill。 |
| 差旅申请（OA 也可能显示“出差申请”） | 走 `oa.workflow.travel.application.draft`。 |
| 业务接待报销 | 加载业务接待报销专家技能 `oa-reception-expense`。使用新版华清 CLI 的 `oa.expense.reception.draft` 一次保存费用行，并按同一单号回读。 |

使用 `oa.workflow.search` 时，逐条核对候选所属类型。只选择和展示上表中的流程，且须符合本次办理意图；忽略其他结果，不将它们作为候选，也不通过通用工具新建或改写它们。明确请求范围外流程时，直接说明暂不办理，不擅自改办其他流程。

新建失败时不要改写相似旧单；只更新用户指定的单据或已核实属于本次的草稿。写入结果未明时先查原执行状态。报销遇到资料缺失、歧义或金额冲突时，集中询问，回读已保存的字段。遵照现有发起权限、身份、发票关联和审批规则。

保存、补填、创建或正式提交后，先按本 Skill 的要求回读核对同一单据，再在最终回复中原样给出成功工具结果的 `workflowLink.markdown`，作为可点击的 OA 表单链接。不能只报 requestId、把 URL 放进代码块，或让用户再追问链接。仅已保存的草稿写“已保存草稿”，部分完成的草稿仍明确缺项；生成链接不表示已完成保存或已提交审批。

优先原样粘贴成功工具结果自带的 `workflowLink.markdown`；链接的完整 URL 必须与 `workflowLink.url` 逐字一致，不能修改协议、域名、端口、路径或查询参数，也不根据记忆重拼地址。对应的 `workflowLink.requestId` 必须与本次回读的业务单号一致，保持 ID 字符串的完整精度；不用执行记录 ID、模板 ID、表单定义 ID、其他人的旧单或接口请求跟踪号替代。一次处理多张单据，每张分别列出表单名称、单号、保存状态和链接。已有单据仅查询/核对时也可附其链接。

拿到单号但尚无链接时，用原 profile 对该单号调用只读 `oa.workflow.detail`，从成功结果取得链接；这一步不新增草稿、不重新执行原写入，也不改变未决操作的恢复规则。`workflowLink.url` 不可用时，保留真实保存结论与单号，说明链接暂无法生成，不猜地址、不携带密钥/token 构造链接；普通 OA 登录由浏览器处理。

接待专用 CLI 的草稿回执直接提供 `formUrl`，按同一单号独立回读后，将该地址作为可点击的表单链接返回。
