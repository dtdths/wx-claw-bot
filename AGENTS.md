# AGENTS

## Agent skills

### Issue tracker

Issues live in GitHub Issues. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles mapped to default label strings (`needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Multi-context layout — root `CONTEXT-MAP.md` pointing to per-context `CONTEXT.md` files. See `docs/agents/domain.md`.

## Branching

- **主干**：`master`（`origin/HEAD`）。所有分支从 `master` 切出，经 PR 合回，不直接 push 到 `master`。
- **功能开发**：`feat/#<issue>-<slug>`，例 `feat/12-wechat-login`
- **调研**：`research/#<issue>-<slug>`（与 `wayfinder:research` 标签对齐；可用 `wayfinder/research/#<issue>-<slug>`）
- **原型**：`prototype/#<issue>-<slug>`（与 `wayfinder:prototype` 标签对齐；可用 `wayfinder/prototype/#<issue>-<slug>`）
- **其他杂项**：`task/#<issue>-<slug>`
- **PR 标题**：`#<issue> <type>: <summary>`，body 关联 `Closes #<issue>`
