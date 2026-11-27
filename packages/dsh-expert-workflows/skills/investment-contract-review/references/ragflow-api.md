# RAGFlow 法律条款检索

## 配置

- 知识库 ID：`26f85aba859911f1a4d14382ba2d3acd`
- `page_size`：8（每个问题的内部候选数）
- `top_k`：128
- `similarity_threshold`：0.25
- `vector_similarity_weight`：0.35
- `highlight`：false
- `keyword`：false
- `toc_enhance`：false
- `use_kg`：false

使用 Retrieval API，不读取 Chat 配置，不调用 Chat Completion API。

## 调用

只执行内置脚本，不直接执行 curl 或 jq，不创建请求、响应或缓存文件：

```bash
bash scripts/retrieve-legal-clauses.sh \
  '基于跨文件完整事实形成的法律问题1' \
  '基于跨文件完整事实形成的法律问题2'
```

一次传入全部核心问题。脚本内部依次调用 `POST /api/v1/retrieval`，在内存中汇总结果，按完整 chunk ID 和规范化正文跨问题去重。每个问题最多保留2条，全局最多10条，单条正文最多2500字符。

问题必须包含已证明的主体角色、组织类型、跨文件汇合事实、待核验义务或效力，以及可能涉及的法律主题。未知身份写“待核实”，不得推断。

## 证据使用

脚本只输出：

- `content`；
- `document_id`；
- `chunk_id`；
- `document_name`；
- `similarity`；
- `page_number`。

当前 Agent按法律名称、条号、正文、适用主体、交易方向和有效版本再次核验。正文不同的新旧法规版本不得合并。截断内容只作为相关片段，不得宣称是完整法规全文。

首次批量结果中某个问题为空、明显无关或缺少法条正文时，只改写该问题并补充调用一次。两次仍无有效结果时写“知识库未检索到充分依据”，不得解释为合同合规。

部署提供法律检索连接。脚本提示连接未配置或返回 HTTP 401/403 时，记录该实例需要维护人员检查法律检索连接，继续其他可审查事项。不要搜索凭据、配置文件或用户工作区，不要求用户提供密钥。HTTP 429、5xx 或超时由脚本按策略重试。
