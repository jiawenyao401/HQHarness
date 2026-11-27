# HQHarness Docker 网页端

网页端复用当前分支的 Harness Web UI、审批策略和差旅 Skill。运行容器使用普通用户，安装资源在镜像内，模型 Key / OA 应用凭据以文件挂载，会话、上传附件和 OA 本地状态分别保存在 data、workspace 中。这里不依赖 Electron、Huaqing Switch 或 Mac 桌面控制桥。

配置：复制 `.env.example` 为 `.env`，填访问 IP、端口和完全一致的 `HQHARNESS_WEB_TRUSTED_HOSTS`。`HQHARNESS_BIND_IP` 可以指定一体机的局域网地址。默认新会话为 `autonomous`（danger-full-access + always）；OA Skill 仍默认保存草稿，提交审批需要用户明确授权。

准备 `secrets/model-api-key`、`secrets/oa-app-key`、`secrets/oa-app-secret`、`secrets/oa-master-key`（32 字节随机值的 Base64）。目录归 UID 1000 所有，凭据文件权限 0600，secrets 目录 0700。不要将真实配置或密钥提交到 Git。

`data/oa/config.json` 使用 CLI 的 schemaVersion 1，默认 profile 为 `oa-test`。按目标环境配置 baseUrl、tenantKey、corpId、operatorId 与差旅工作流，凭据引用使用 `file:/run/secrets/oa-app-key` 和 `file:/run/secrets/oa-app-secret`。测试和生产环境不能混用。模型使用百炼兼容接口、`qwen3.8-flash`；如需其他模型，修改 profile.patch.yml 的模型配置。

在本目录运行 `docker compose build`、`docker compose up -d`。首次登录使用 `docker logs hqharness-web` 输出的 token 地址，将其主机和端口替换为 `.env` 配置的外部地址；token 只用于登录交换，浏览器 cookie 会持久化。容器重启会生成新的首次访问 token，已登录浏览器 cookie 继续有效。

网页中选择 `/workspace` 工作区，上传 PDF 等材料，用自然语言发起差旅草稿。服务器文件选择器展示容器内目录；从本地电脑提交文件请使用消息输入框的“文件”上传入口。

OA 初次配置后，在容器内执行 CLI 的 `auth login --provider oa --profile oa-test --format json --non-interactive`，再执行 `api call oa.identity.verify --input -`（标准输入 `{}`）和只读身份查询。不要将认证结果原文粘贴到公开日志。

验收：`python3 smoke.py --container hqharness-web --url http://访问IP:端口` 检查 token 登录、差旅 Skill、默认自主策略和未登录 API 的 401，只创建一个空白测试会话，不写 OA。另需在实际网页验证模型响应、文件上传和材料读取。`docker compose ps` 应显示 healthy。

部署升级保留 data、workspace 和 secrets；`docker compose down` 只停止本服务，不使用 `down -v` 或清理其他容器。需要回滚时保留旧镜像摘要并切回旧镜像。

Node 基础镜像按摘要固定，BASE_IMAGE 可指向持有同一镜像的内网标签。构建通过现有锁文件安装依赖，npm 镜像可由 NPM_REGISTRY 参数指定；CLI 使用同一份不可变 vendor 包及已记录的兼容层，在 Node 中准备，无需下载 Electron。

现有测试账号统一升级使用 [`test_fleet.py`](test_fleet.py)，以武文斌为应用模板，保留每人的状态和身份。日常预检、候选镜像、全员部署及回退命令见 [`test-fleet.md`](test-fleet.md)，固定清单见 [`test-fleet.inventory.json`](test-fleet.inventory.json)。后续测试同步通过该脚本执行，不再逐账号临时拼接部署命令。
