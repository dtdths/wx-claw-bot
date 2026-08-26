# #6 决策记录 — Monorepo 形态与双轨取舍

> 来源：wayfinder 地图 #1 的 grilling（HITL）。状态：已定案，可进入实现（首版只规划，plan don't do）。
> 关联：#2 D11（UIAdapter）、#5 报告 §4.5（iLink 风险提示：条款保留变更/中止权力）。

## L1 仓库骨架（pnpm workspace，三包）

```
wx-claw-bot/
├─ pnpm-workspace.yaml        # packages: ["src/*"]
├─ package.json               # 根 scripts/工具链
├─ .npmrc                     # registry=https://registry.npmjs.org/（避 P9 私有源坑）
├─ .gitignore                 # .ilink-accounts.json / .ilink-cursors.json / .ilink-session.json / *.db / .env
├─ src/
│  ├─ contracts/              # 共享类型包（MessageEvent、visibleTo、工具契约、MemberId）——类型唯一事实源
│  ├─ agent/                  # Agent 本体（记忆 SQLite+sqlite-vec / LLM_PROVIDER / 工具注册表）
│  └─ ilink/                  # iLink 链接层（协议/账号/游标/UIAdapter 插口）
├─ docs/
│  ├─ CONTEXT-MAP.md          # 领域地图（多 context）
│  ├─ adr/                    # #2/#3/#4/#6 决策镜像（首 commit 时落）
│  └─ agents/                 # 已有
└─ README.md
```

## L2 管理界面预留

- 后期将增加前端/后台界面（可视化消息列表处理等）→ 对应 #2 UIAdapter 插口；布局预留扩展位（如 `apps/web`）。
- **首版不做**，不阻塞三包骨架；后续以 wayfinder:prototype 票演进。

## L3 敏感文件与配置约定

- 三个数据文件：`.ilink-accounts.json`（账号名册+凭证，含 bot_token，禁提交）；`.ilink-cursors.json`（长轮询游标，防重/漏，P6）；`.ilink-session.json`（原型「登录会话」存储，`ilink-echo.mjs:26` 用名；与 accounts 同类，新架构收敛统一，gitignore 三者全拦兜底）。
- 环境变量约定沿用 code-bot：`process.env.ILINK_ACCOUNTS_FILE || 默认路径`（含 ILINK_CURSORS_FILE 等），部署可改数据目录，不改代码。
- `AGENTS.md` Branching：**不微调**。

## L4 双轨取舍

- **企微 webhook 群通知（code-bot SPEC v1）正式砍掉** → 本项目 Out of scope，不写实现。
- **文档级降级预案**：若 iLink 通道不可用（条款风险见 #5 §4.5），可回退 SPEC v1 企微群通知路线——仅文档备注，不实现。

## L5 部署基线（最小可交付假设，可改）

- 家庭规模：3–6 个账号（对应 3–6 个家人的微信 bot）。
- 运行形态：单机常驻（本机/NAS 或云 VPS）+ 进程守护：**pm2**（先简单；要更稳可换 systemd）。

## L6 交付物

- 本决策记录 = 落地清单 + 双轨取舍决策 + 部署假设 + 管理界面预留说明。
- `docs/adr/` 镜像（#2/#3/#4/#6 决策）随首个 commit 一起落库。

