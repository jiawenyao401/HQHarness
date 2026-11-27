---
name: oa-business-travel-application
description: 办理或分析 OA 出差申请，核对申请人、目的地、同行人、日期及支持材料，保存并独立回读待提交草稿。
---

# 出差申请

本技能适配 DSH 内置 huaqing-cli。使用 `huaqing_oa`，先以 `schema` 读取 `input:{operation:"oa.workflow.travel.application.draft"}`；业务调用把命令标识放在 `operation`，业务对象放在 `input`。不得执行旧 Python `oa travel-apply` 命令。

核对当前获准 profile 与操作人，申请人必须符合该 profile 的权限。整理 applicantName、applyDate、reason 和 entries（每段 startDate、endDate、headcount、destination）；日期为有依据的 YYYY-MM-DD，人数为正整数，地点必须明确。同行人 companions、itinerary 和材料 materials 按实际 schema 与用户事实填写。保留全部行程，不从发票开票日期推断出行日期。不猜人员、单位、城市编码或附件 ID。

仅分析和查询不写入；用户要求办理或保存时创建一张草稿。先 `execution:{dryRun:true}`，核对全部缺项，再以 `execution:{confirm:true,idempotencyKey:"本任务稳定键"}` 保存。缺必填事实集中说明，不创建空单。读写沿用一个已确认 profile；写入结果未知时用 operations.status/reconcile 按原执行 ID 只读核对，不换键重建。

成功须同时确认 draftSaved=true、readback=live，并使用 oa.workflow.detail 独立读取同一 requestId，核对人员、日期、目的地、附件、未提交状态。最终给出实际单号和 formUrl、已保存字段及待补项。正式提交另需明确授权。

业务细节可按需读 references/legacy/ 下的字段及政策资料；旧资料的硬编码 ID、Python 命令和相邻 Skill 路径不是运行入口，以当前 huaqing_oa schema 和实时表单为准。
