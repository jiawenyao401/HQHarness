# 出差申请 Schema

> 最后核验：2026-09-15。来源为当前 `oa travel-apply schema` 与 CLI 固定 Schema。字段或流程配置变化后，应重新查询并更新本文件；不得从截图、历史草稿或显示顺序推测 ID。

## 表单资源

| 项目 | 当前值 |
|---|---|
| 流程 ID | `1252645225185501195` |
| 表单 ID | `1252645220705984513` |
| 模块 | `workflow` |
| 表单名称 | 出差申请 |
| 差旅子表 ID | `1252645762056413187` |

## 主表字段

| 数据 Key | 字段 ID | 中文名 | 组件 | 写入方式 | 必填 |
|---|---|---|---|---|---|
| `sqr` | `1252645396858363906` | 申请人 | Employee | `dataOptions` | 是 |
| `sqbm` | `1252645396858363907` | 申请部门 | Department | `dataOptions` | 是 |
| `sqsj` | `1252645396858363908` | 申请时间 | DateComponent | `content` | 是 |
| `ccsy` | `1252645396858363909` | 出差事由 | Text | `content` | 是 |
| `txry` | `1252645396858363910` | 同行人员 | Employee | `dataOptions` | 否 |
| `xcap` | `1252645762056413185` | 行程安排 | Text | `content` | 否 |
| `fj` | `1252645762056413186` | 附件 | FileComponent | `dataOptions` | 否 |
| `ccts` | `1253024672692559872` | 出差天数 | NumberComponent | `content` | 是 |
| `sqdw` | `1261100413650616321` | 申请单位 | Subcompany | `dataOptions` | 是 |
| `aqjb` | `1270825662753775617` | 安全级别 | NumberComponent | `content` | 是 |

## 差旅子表字段

所有子表字段必须携带同一逻辑行的正整数 `dataIndex`。同一行的 `(subFormId, fieldId, dataIndex)` 不得重复。

| 数据 Key | 字段 ID | 中文名 | 组件 | 写入方式 | 必填 |
|---|---|---|---|---|---|
| `qzsj` | `1252645762056413189` | 起始时间 | DateComponent | `content` | 是 |
| `rs` | `1252646071193395201` | 人数 | Text | `content` | 是 |
| `ccdd` | `1252646071193395202` | 出差地点 | City | `dataOptions` | 是 |
| `jssj` | `1253024578069061633` | 结束时间 | DateComponent | `content` | 是 |
| `txry` | `1260349108023508993` | 同行人员 | Employee | `dataOptions` | 否 |

## Schema 更新规则

- 任何创建、修改或提交前，以当前 OA Schema 为优先证据。
- 仅流程 ID 可由兼容流程覆盖；表单 ID、字段 ID 与子表结构必须保持匹配。
- 本文件只记录 Schema；字段值决议与 payload 形状读取 [form-data.md](form-data.md)，一致性规则读取 [validation.md](validation.md)。
