# 出差申请 FormData

> 生成或修改 `formData` 前读取本文件及 [schema.md](schema.md)、[validation.md](validation.md)。本文件只规定 payload 形状和字段交接，不决定人员、组织、城市或附件的事实来源。

## 外层结构

交给 `oa-workflow` 的首次保存或字段 patch 只包含以下结构：

```json
{
  "formId": "1252645220705984513",
  "module": "workflow",
  "dataDetails": []
}
```

不得把 `userid`、`requestId`、`workflowId`、流程状态、审批意见或 submit 参数放入 `formData`。

## 字段写入形状

### `content` 字段

```json
{"fieldId":"<字段 ID>","content":"<值>"}
```

- 日期使用 `yyyy-MM-dd`。
- OA 回查可能把数字型或文本型人数规范化为字符串；写后验证应以 OA 回查的规范化快照为准。
- `ccts` 必须来自已核对的出差天数；`aqjb` 必须来自已确认的安全级别映射，不能根据显示名称猜测数值。

### `dataOptions` 字段

```json
{
  "fieldId": "<字段 ID>",
  "dataOptions": [
    {"optionId":"<系统 ID>","content":"<显示值>","type":"<可选类型>"}
  ]
}
```

- 申请人、部门、单位和同行人员分别使用当前 OA 查询得到的 option；不得混用 `userId` 与人员记录 `id`。
- City 必须同时提供同一城市记录的 `optionId` 和 `content`，不得写普通文本。
- 未提供同行人员或附件时，省略整个字段；不得提交空 option。

## 差旅子表行

每段行程使用相同的 `dataIndex`，从 1 递增：

```json
[
  {"fieldId":"1252645762056413189","content":"2026-09-20","dataIndex":1},
  {"fieldId":"1252646071193395201","content":"1","dataIndex":1},
  {"fieldId":"1252646071193395202","dataOptions":[{"optionId":"<城市 ID>","content":"中国/省/市"}],"dataIndex":1},
  {"fieldId":"1253024578069061633","content":"2026-09-22","dataIndex":1}
]
```

子表同行人员仅在存在已确认同行人员时添加 `1260349108023508993`。不得为“无同行”创建空数组或空值。

## 首次保存与修改

- 新草稿：`oa workflow create` 创建空白待提交草稿，再以 `save-request` 一次保存完整当前目标。
- 已有草稿：先回查完整现状，再以 `save-form-data` 仅提交差异字段，并按 workflow 规则验证。
- 保存后，以写后验证或只读回查确认远端已落库；接口接受响应本身不是验收结果。
