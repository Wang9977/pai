# PAI · 个人知识复习 Agent

一个基于 Pi 的本地优先 MVP，复习前端、后端和 Agent 开发知识。包含 12 个精选知识点、主动答题、反馈、历史记录和间隔复习。

## 快速启动

需要 Node.js 22.19+（推荐 Node.js 24 LTS，使用内置 `node:sqlite`）。

```sh
npm ci --ignore-scripts
npm run dev
```

打开 http://127.0.0.1:3000 。开发模式同源提供前端和 API；修改前端后刷新页面即可，修改后端需要重启。

生产方式：

```sh
npm run build
npm start
```

默认仅监听 `127.0.0.1`，未配置登录变量时保持匿名本地模式。公网部署必须使用下面的 HTTPS 和站内登录配置。

## GitHub Pages：无需后端的静态自评版

Pages 部署地址为 `https://wang9977.github.io/pai/`。该构建模式保留三方向知识、答题、自评、错题历史和复习排期，使用浏览器 IndexedDB 保存数据，不调用 Node.js 服务，也不需要本机一直开机。

- Pages 是**静态自评模式**，不提供 Pi AI 评分或服务器登录；正常 `npm run build` / Docker 模式仍保留原有 Pi 服务端能力。
- 成绩仅保存在当前浏览器/站点来源中，不跨设备同步。清除站点数据或使用无痕模式可能丢失记录。
- 公开发布的只有知识题库和应用代码，现有服务器数据库、登录密码和模型密钥不会上传到 Pages。服务器上的旧记录保留，不自动迁移到浏览器。
- 静态题库的参考答案包含在构建产物中，界面在提交前不显示；这不是防作弊考试系统。

仓库管理员先在 **Settings → Pages → Source** 选择 **GitHub Actions**。如果仓库是私有的，需要支持私有仓库 Pages 的订阅；不要为了部署未经确认就改为公开。

`.github/workflows/pages.yml` 在 `main` 推送后自动测试、构建并部署。默认 `GITHUB_TOKEN` 不能代替管理员首次启用 Pages；若未启用，部署步骤会明确失败，需要启用后重新运行工作流。

本地验证：

```sh
npm run build:pages
npm run test:pages
```

`PAI_BUILD_BASE` 控制 Vite 项目路径，Pages 构建默认为 `/pai/`；`VITE_STATIC_MODE=true` 仅在构建时启用浏览器存储适配。该静态构建不要作为现有 Node 服务的前端替换使用。

## 服务器部署：Docker + HTTPS + 登录保护

生产部署采用前后端同域名：Caddy 提供 HTTPS，Node 提供站内登录和 Cookie 会话，Node 服务只在 Docker 内部网络暴露，SQLite 保存在命名 volume 中。镜像内运行编译后的 JavaScript，不依赖 `tsx` 或开发依赖。

需要一台已授权访问的 VPS、Docker Compose，以及解析到该 VPS 的域名；服务器开放 TCP 80/443。首次 HTTPS 证书申请需要域名解析生效。下面的配置不会自动创建服务器或设置 DNS。

1. 在服务器克隆本仓库。
2. 复制 `deploy/.env.example` 为 `deploy/.env`，设置 `PAI_DOMAIN` 和登录用户。
3. 执行 `docker run --rm -it caddy:2-alpine caddy hash-password`，交互输入自己的密码；把生成的 bcrypt 哈希用单引号包裹后写入 `PAI_LOGIN_PASSWORD_HASH`。不要使用示例密码或提交密钥。
4. 若需要 AI 评价，在 `deploy/.env` 配置三项 `PAI_*` 模型变量；否则明确使用自评模式。
5. 启动：

```sh
docker compose --env-file deploy/.env -f deploy/compose.yaml up --build -d
docker compose --env-file deploy/.env -f deploy/compose.yaml ps
docker compose --env-file deploy/.env -f deploy/compose.yaml logs --tail=100
```

访问 `https://你的域名` 会显示站内登录页，而不是浏览器原生认证弹窗。登录成功后保持 7 天，刷新和请求 API 不需要再次输入密码。错误密码会显示明确提示。未经登录不能访问复习数据；登录页和静态资源可公开加载。不要给 `app` 服务额外添加宿主机端口映射，否则会绕过 HTTPS 保护。

- SQLite 在 `pai_pai-data` volume 的 `/var/lib/pai/pai.sqlite` 中，重建容器或更新镜像不会删除记录。
- Caddy 的证书和配置也使用持久化 volume。
- 更新时拉取代码，再执行相同的 `up --build -d` 命令。
- 停止时使用相同前缀执行 `down`，**不要执行 `down -v`**，它会删除数据库和证书 volume。
- 登录保护用于个人单账号部署；不提供独立用户账号、角色或按用户隔离的数据。使用强密码。AI 评价仍有运行轮数、并发与超时限制。
- 会话是随机令牌，数据库只保存令牌哈希；Cookie 为 HttpOnly、SameSite=Lax，公网 HTTPS 使用 Secure 和 `__Host-` 前缀。会话随 SQLite 持久化，退出登录会撤销当前会话，修改登录配置会使旧会话失效。密码不保存在浏览器 localStorage/sessionStorage 中。
- 每分钟最多尝试登录 20 次。Cookie 登录依赖 HTTPS，除本地验证外不要使用 HTTP；不要复用其他账号的密码。

`HOST` 默认 `127.0.0.1`。设置 `HOST=0.0.0.0` 时必须配置 `PAI_PUBLIC_ORIGIN` 和 `PAI_LOGIN_PASSWORD_HASH`。配置公网来源时即使绑定回环地址也需要登录保护。该来源配置用于校验 API 的 Host/Origin，不代替身份认证。本地未配置登录变量时保持原有匿名复习模式。

这套方案不依赖 GitHub Pages。Pages 单独部署只能提供静态前端，不能运行 Pi 接口或 SQLite；没有后端目标时不能声称完整应用已公网部署。

### 无服务器账号时：临时公网预览

可以通过 Cloudflare Quick Tunnel 分享完整应用，不需要 Cloudflare 账号或自有域名。需要本机 Docker 和 `cloudflared`（使用官方安装方式）；可以通过 `PAI_CLOUDFLARED` 指定已安装的可执行文件。

```sh
npm ci --ignore-scripts --include=dev
npm run preview:deploy
```

首次启动脚本会生成随机登录密码，后续重启保留已有密码。登录页使用 Cookie 会话保护复习接口，不触发浏览器原生认证弹窗。只有实际 HTTPS、HTTP→HTTPS 重定向及站内登录检查通过后才输出地址。隧道服务失败或限流会明确报错，不输出虚假的已上线状态。

地址、用户名和密码仅保存在忽略提交的 `deploy/preview/access.json` 中，目录权限为 700、文件权限为 600，不上传 GitHub。首次启动会通过 SQLite 备份机制迁移本地复习记录；之后复用带项目标签的 `pai-preview-data` volume，停止预览不会删除记录。模型配置仍来自本机 `.env`，没有密钥时明确使用自评模式。

**这不是永久云部署**：电脑、Docker 和启动进程必须持续运行；免费隧道没有生产可用性保证，重启会得到新域名。前台运行时用 Ctrl+C 停止；由助手后台启动的预览可要求助手停止。仅本机回环地址开放代理端口，后端不直接暴露。代理强制要求 HTTPS 的转发标识，HTTP 访问先重定向，不直接挑战登录密码。不要删除数据库 volume，也不要分享登录信息。当前应用不依赖 SSE，兼容 Quick Tunnel 的限制。

## 两种评价方式

### 自评模式：无密钥也能运行

不配置 AI 环境变量即可使用。先独立提交答案，再查看参考答案、评分要点与阅读来源；选择“还没掌握 / 部分掌握 / 独立答对”后保存记录并排期。**这不是 AI 自动评分**，界面和历史记录都会明确标注。

### Pi AI 模式

复制 `.env.example` 为 `.env`，同时设置以下三项并重启：

```dotenv
PAI_PROVIDER=openai
PAI_MODEL=你的模型ID
PAI_API_KEY=你的API密钥
```

使用 Pi 1.7.0 支持的提供商与模型 ID，不是模型显示名称。可在 Pi 官方模型列表或所安装 SDK 的模型目录中查找。三项配置不完整或模型不存在会明确报错，不会自动降级为自评。`.env` 已被忽略，不能提交密钥。

Pi SDK 负责实际模型调用、工具循环和事件处理，只开放 `get_review_reference` 只读工具。关闭项目/全局扩展、Skills、上下文文件与默认编码工具；凭据、设置和 Pi 会话仅保存在内存中。业务成绩单独写入 SQLite。

模型只接收本题、你的答案、评分依据与来源，不读取任意笔记或项目。**使用云模型时，这些数据会发送给所选模型提供商。**模型返回结构化反馈，分数 80+ 为掌握、40–79 为部分掌握、0–39 为未掌握。评分与引用经过校验；无效输出最多重试一次，运行限制为 60 秒、6 轮。失败不会计分，可以重试。

AI 评分是辅助意见，不是权威测评。本 MVP 尚不支持修改已保存的 AI 成绩，也不执行用户代码。

## 复习与数据

- 优先选择到期知识点，其次未复习知识点，最后已复习知识点。
- 连续独立答对的间隔为 1、3、7、14、30 天，最高 30 天。
- 未掌握重置阶梯并在 1 天后复习；部分掌握保留阶梯但在 1 天后再测。
- 学习天数按服务端本地日历计算，排期间隔使用完整 24 小时。
- 同时只保留一个未完成题目。提交前可以放弃；自评提交后需要完成自评。
- 答案提交具有持久幂等标识；记录和排期在同一事务中更新。
- 页面刷新可恢复当前题目、待自评状态和历史记录。未提交草稿保存在该浏览器的 localStorage。历史页面可筛选“待巩固 / 错题”。
- 数据默认在 `data/pai.sqlite`；可设置 `PAI_DATA_DIR`。备份前停止应用，再复制整个数据目录（含 SQLite 的 WAL 文件）。删除浏览器草稿不会删除服务端成绩。
- 知识正文、题目与参考资料在 `server/catalog.ts` 中，当前为小型固定题库；开始复习时保存题目快照。来源链接供核对，不代表应用在线抓取了内容。

## MVP 边界

相较完整技术方案，本版优先完成可验证的复习闭环：使用人工编写的题目，Pi 负责评价而非自由生成；按领域注入复习方向，不依赖原生 Skill 自动路由；知识检索为标题/描述/标签过滤，没有向量库、联网检索、SSE 文本流、多 Agent、提醒推送或代码沙箱。AI 评价期间显示等待状态，并一次性返回校验完成的反馈。

## 验证

```sh
npm run typecheck
npm test
npm run build
npm run build:server
npx playwright install chromium
npm run test:e2e
# 可选：需要 Docker，占用本机 3112 端口，只创建并清理独立测试容器/volume
npm run test:deploy
```

单元/API 测试覆盖三方向闭环、排期阈值、禁止提前泄露答案、幂等、并发、错误处理和数据库重开恢复。Pi 集成测试通过 SDK 官方本地 Faux Provider 执行真实会话和工具循环，不需要密钥、不发送网络请求。浏览器测试覆盖答题、刷新恢复、自评、历史与移动端布局；使用独立测试数据库。

容器测试使用明确的测试专用密码，验证站内登录无原生弹窗、错误来源拒绝访问、非 root 且不依赖开发包的运行环境，以及重建容器后 SQLite 记录、排期与登录会话仍存在。测试通过不代表公网域名或 TLS 证书已部署。

## 结构

```text
client/             React 界面、知识过滤与答题交互
shared/             API 契约与输入/模型输出 Schema
server/catalog.ts   可信题库和来源
server/evaluator.ts Pi 模型与工具接入
server/store.ts     SQLite 持久化、事务和会话状态
server/scheduler.ts 确定性复习排期
server/app.ts       Fastify API、输入验证和本地来源限制
tests/              单元、API、Pi 集成与浏览器测试
```

Pi 版本与包名以锁文件为准；当前使用 `@earendil-works/pi-*` 1.7.0，不能混用旧 `@mariozechner/pi-*` 教程接口。
