# 以武文斌为模板部署 DSH 测试账号

统一入口是 `test_fleet.py`，账号和地址在 `test-fleet.inventory.json`。当前清单包括武文斌、柴立身、杨贺淇、姚志清、刘军、贾文耀、宁文杰。脚本只操作清单中的 TEST 容器和 `harness` 服务；个人 OA 配置、密钥、模型及业务网关地址、端口和数据挂载分别保留。

脚本使用 Python 标准库和宿主 Docker/Compose。可在有 Docker 权限的目标主机运行；也可从本机使用 `--host` 通过 SSH 执行，远端需允许 `sudo -n python3`。SSH 已有别名优先；自定义跳板端口和私钥用 `--ssh-port`、`--ssh-key`、`--ssh-host-key-alias`，不把私钥内容写入配置。

## 日常更新

当前工作区可直接使用 `./deploy/web/test-fleet.sh`，它已封装现有测试机的 SSH 入口，默认私钥沿用本机既有授权文件。更换操作机器时通过 `DSH_TEST_HOST`、`DSH_TEST_SSH_PORT`、`DSH_TEST_SSH_KEY`、`DSH_TEST_HOST_KEY_ALIAS` 环境变量配置，不复制私钥内容。

```sh
./deploy/web/test-fleet.sh plan
./deploy/web/test-fleet.sh capture --image hqharness-web:0.1.0-test.20261126.2
./deploy/web/test-fleet.sh deploy --only wwb
./deploy/web/test-fleet.sh deploy
./deploy/web/test-fleet.sh verify
```

部署已有的 DSH 整包时，在 Linux 验证同一镜像后，可执行 `./deploy/web/test-fleet.sh select --image "$DSH_IMAGE_TAG" --image-id "$DSH_IMAGE_ID"` 指定候选。传入完整的版本标签和 `sha256:` 镜像 ID。接着执行单账号 `deploy --only wwb`、全员 `deploy` 和 `verify`。

先完成武文斌账号的改动及 Linux 开发验收，再以其应用内容生成一个新版本的测试候选。不要手工覆盖已发布的镜像标签。

```sh
python3 deploy/web/test_fleet.py plan --host DSH_TEST_HOST
python3 deploy/web/test_fleet.py capture --image hqharness-web:0.1.0-test.20261126.2 --host DSH_TEST_HOST
python3 deploy/web/test_fleet.py deploy --only wwb --host DSH_TEST_HOST
python3 deploy/web/test_fleet.py deploy --host DSH_TEST_HOST
python3 deploy/web/test_fleet.py verify --host DSH_TEST_HOST
```

以上命令在 HQHarness 仓库根目录执行。下一次更新使用新的候选版本。`capture` 将候选镜像 ID 和应用清单摘要写入远端状态目录；后续 `deploy` 只允许部署该固定候选。单账号试部署通过后再部署全员。重复执行时，运行镜像、应用摘要和重建配置均已一致的账号不重建。

- `plan` 检查固定清单、服务配置、TEST 绑定、会话数量和活动任务，输出不包含密钥的摘要。
- `capture` 比较武文斌容器与其配置的基础镜像，只打包 `/app` 下的应用/依赖/CLI 与指定 CLI 入口。禁止 `docker commit`；不复制 `/data`、工作区、个人 home、临时目录或密钥；基础镜像含私人数据时拒绝发布。构建后逐文件核对内容、链接和模式。
- `deploy` 在改动前检查所有目标空闲，逐账号备份其原应用、配置和数据挂载，优雅停止后保存该账号的 home 与临时目录，再用原 Compose 配置创建新容器并恢复这些目录。不会把武文斌的会话、文件或身份覆盖到其他账号。
- 升级后核对个人环境变量、端口、资源和网络配置、文件/密钥/OA 配置摘要、原会话清单、七项技能发现、未登录访问的 401，以及完整应用摘要。镜像按固定 image ID 写入各自的重建配置。
- 单个账号失败时自动恢复其自己的原应用和状态，停止后续账号；已成功的账号保持本次版本。活动任务未结束时拒绝停止容器，稍后重试同一命令。

## 回退

部署输出中的 `run` 是可回退的批次路径。备份保留在部署主机，目录和私有回执仅管理员可读。

```sh
python3 deploy/web/test_fleet.py rollback --run /data/agentos-ws00-deployments/test-fleet-operator/runs/RUN_ID --only chailishen --host DSH_TEST_HOST
```

不传 `--only` 则按相反顺序回退该批次中实际升级的账号。回退恢复该账号自己的原应用镜像并继续保留当前用户数据，不自动把工作区或会话倒回旧备份；原始数据归档留作人工灾难恢复依据。未升级的账号无回退记录，不受影响。

## 操作边界

- 状态目录默认 `/data/agentos-ws00-deployments/test-fleet-operator`，全局文件锁防止同一状态目录并发部署。保留 `images/`、`runs/` 和 `candidate.json`，不要自动清理备份。
- 新增测试人员时，先建立其独立 TEST 实例、凭据、端口和挂载，再加入清单；脚本不会自动创建员工身份或复制武文斌的密钥。
- `harness` 配置如新增了 Compose 服务依赖，需先审核部署策略；脚本不会为更新 UI 顺带重建法律、数据库或生产服务。
- 本流程属于测试部署，不执行 Git pull/push/merge、正式发布或 OA 审批。真实业务、模型额度、票据写入和每项技能自然语言全流程仍按各自验收范围处理。
