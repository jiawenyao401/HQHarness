# 业务接待报销表单 Schema

## 表单标识

```json
{
  "workflowId": "1253310704453410893",
  "formId": "1253310704453410816",
  "formName": "业务接待报销",
  "module": "workflow"
}
```

所有 ID 使用字符串，避免大整数精度损失。

## 字段确认状态

当前表单字段结构已通过开放平台文档接口 `GET /workflow/v2/getFieldById` 确认，查询参数为 `userid=1248947120841285745`、`id=1253310704453410816`。字段 ID、`dataKey`、`componentKey`、必填性和子表 `subFormId` 以本文下方字段表为准。

已执行的只读探测：

- `oa auth get-code --state agent` 成功
- `oa auth token --use-cached-code` 成功
- `oa auth status` 显示 token 有效
- `oa person query --name 梁广伟 --format summary` 返回唯一人员记录 `id=1251459968620912704`
- `oa workflow get-info 1251459968620912704 1253310704453410816` 成功，当前返回空列表
- `oa form schema 1251459968620912704 1253310704453410816` 返回上游错误 `1300005`：该人员对表单无权限
- `oa person query --name 武文斌 --format summary` 返回唯一人员记录 `id=1248947120841285745`、`userId=1250360993899061306`
- `oa form schema 1248947120841285745 1253310704453410816` 和 `oa form fields 1248947120841285745 1253310704453410816` 返回上游错误 `1300005`：该人员对表单无权限
- `oa workflow get-info 1248947120841285745 1253310704453410816` 成功，当前返回空列表
- 使用 `userId=1250360993899061306` 调用 `oa form schema`、`oa form fields` 或 `oa workflow get-info` 均返回用户 ID 无效；后续远程命令使用人员记录 `id`，不使用 `userId`
- 使用 `1253310704453410893` 作为 `formId` 调用 `oa form schema` 和 `oa form fields` 均返回上游错误 `1300004`：表单不存在；该 ID 不应作为字段定义接口的表单 ID
- 使用 `1258525520554263318` 作为 `formId` 时，`oa workflow get-info 1248947120841285745 1258525520554263318` 成功并返回空列表；`oa form schema` 和 `oa form fields` 均返回上游错误 `1300005`：该人员对表单无权限
- 使用 `1268995229405651739` 作为 `formId` 时，`oa workflow get-info 1248947120841285745 1268995229405651739` 成功并返回空列表；`oa form schema` 和 `oa form fields` 均返回上游错误 `1300005`：该人员对表单无权限
- 对照开放平台文档“根据流程表ID查询字段”，文档路径为 `GET /workflow/v2/getFieldById`。当前仓库 `oa form schema` 和 `oa form fields` 调用 SDK 常量 `/form/v2/getFieldById`，该路径返回上游错误 `1300005`：该人员对表单无权限；同参数直接调用 `/workflow/v2/getFieldById` 成功返回字段定义。字段确认以文档路径返回值为准。

## 主表

主表字段：

| 字段 | fieldId | dataKey | type | componentKey | 编码 | 确认状态 |
|---|---|---|---|---|---|---|
| 申请人 | 1253312392526553089 | sqr | 未确认 | Employee | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |
| 申请日期 | 1261545020234547216 | sqrq | 未确认 | DateComponent | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 申请单位 | 1261545020234547215 | sqdw | 未确认 | Subcompany | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |
| 申请部门 | 1253312392526553090 | sqbm | 未确认 | Department | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |
| 报销金额合计 | 1258628015871918081 | bxjehj | 未确认 | Money | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 附件目录 | 1310179374278729728 | fjml | 未确认 | Select | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |
| 附件 | 1253312392526553091 | fj | 未确认 | FileComponent | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |

主表字段不带 `dataIndex`。

## 费用信息

费用信息子表 `subFormId=1258624704292749324`。

| 字段 | fieldId | dataKey | type | componentKey | 编码 | 确认状态 |
|---|---|---|---|---|---|---|
| 发票类型 | 1271119502856052737 | fplx | 未确认 | Text | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 不含税金额 | 1271119502856052738 | bhsje | 未确认 | Money | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 发票日期 | 1258624704292749325 | fprq | 未确认 | DateComponent | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 费用科目 | 1258624704292749326 | fykm | 未确认 | RelateBrowser | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |
| 费用说明 | 1258624704292749327 | fysm | 未确认 | Text | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 相关发票 | 1258626495377997824 | xgfp | 未确认 | EinvoiceComponent | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |
| 相关流程 | 1258626495377997825 | xglc | 未确认 | Workflow | dataOptions | 已通过 `/workflow/v2/getFieldById` 确认 |
| 报销金额 | 1258626495377997826 | bxje | 未确认 | Money | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 购买方 | 1297920996585201667 | gmf | 未确认 | Text | content | 已通过 `/workflow/v2/getFieldById` 确认 |

同一费用行字段使用相同的正整数 `dataIndex`；不同费用行从 `1` 开始递增。

## 收款账户信息

收款账户信息子表 `subFormId=1266399978111344643`。

| 字段 | fieldId | dataKey | type | componentKey | 编码 | 确认状态 |
|---|---|---|---|---|---|---|
| 收款人 | 1266399978111344644 | skr | 未确认 | Text | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 开户银行 | 1266399978111344645 | khyx | 未确认 | Text | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 银行账号 | 1266399978111344646 | yxzh | 未确认 | Text | content | 已通过 `/workflow/v2/getFieldById` 确认 |
| 付款金额 | 1266400257418436609 | fkje | 未确认 | Money | content | 已通过 `/workflow/v2/getFieldById` 确认 |

收款账户默认使用一个逻辑行，四个字段统一使用 `dataIndex=1`。多收款人、拆分付款或多个垫付人未确认时记录未决项，不复制完整报销总额到多行。
