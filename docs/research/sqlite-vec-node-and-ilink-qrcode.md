# 调研小结：sqlite-vec 在 Node ≥24 的接入 & iLink `get_bot_qrcode` 字段语义

日期：2026-05；全部结论基于一手来源（npm registry 元数据、npm 包 tarball 源码、官方文档），逐条附 URL。

## 一、sqlite-vec（Node.js ≥24）

### 1. 官方接入方式：npm 包 `sqlite-vec`，不是手写 `.dylib/.so/.dll` 路径
- 包本体是「平台子包 + JS 封装」：`optionalDependencies` 拉取 `sqlite-vec-darwin-arm64` / `-darwin-x64` / `-linux-x64` / `-linux-arm64` / `-windows-x64`（扩展文件为 `vec0.dylib/.so/.dll`），导出 `load(db)` 与 `getLoadablePath()`；`load(db)` 内部调 `db.loadExtension(平台子包内 vec0 路径)`（已解包 0.1.9 tarball 的 index.mjs/index.cjs 实证）。
- 官方文档明确 `load()` 兼容 node:sqlite、better-sqlite3、node-sqlite3、bun:sqlite。
- latest = **0.1.9**（发布 2026-03-31；alpha 分支 0.1.10-alpha.4）；包本身无 engines 字段，官方 Node 示例 `engines.node >=23.5.0`，Node 24 满足。

### 2. node:sqlite 可以加载；关键坑
- `DatabaseSync` 构造时必须传 **`{ allowExtension: true }`**（默认 false）；否则 Node 24 上之后 `enableLoadExtension(true)` 抛 `ERR_INVALID_STATE`（openclaw issue #77781 实证「with allowExtension:true → OK」）。
- `db.loadExtension(path[, entryPoint])` 自 **Node v23.5.0 / v22.13.0** 起提供（Node 24 官方文档 Version History）。
- `allowExtension` 是构造期开关（文档原文：allowExtension=false 时之后无法再启用），不是运行时随便开。
- macOS dylib 路径无需手写：`sqlite-vec` 用 `import.meta.resolve`/`require.resolve` 解出 `node_modules/sqlite-vec-darwin-arm64/vec0.dylib`。
- 与 better-sqlite3 差异：better-sqlite3 自带 `db.loadExtension(path[, entryPoint])`（官方 API 文档），**无需** allowExtension；且部分 macOS Node 构建的 node:sqlite 以 `OMIT_LOAD_EXTENSION=1` 编译、无运行时绕过（openclaw #66977；OpenClaw 因此改用 better-sqlite3，PR #90323：`enableLoadExtension(true)` 对 node 抛 ERR_INVALID_STATE，better-sqlite3 直接 `db.loadExtension()` 成功）。若 macOS 上 node:sqlite 报「Cannot enable extension loading」，换 better-sqlite3 是社区已验证路径。

### 3. 最小示例（官方 demo 精简，≤20 行）
```js
import { DatabaseSync } from "node:sqlite";
import * as sqliteVec from "sqlite-vec";          // node >=23.5.0
const db = new DatabaseSync(":memory:", { allowExtension: true }); // 坑①：必须开
sqliteVec.load(db);                               // 等价 db.loadExtension(<平台包>/vec0.dylib)
db.exec("CREATE VIRTUAL TABLE vec_items USING vec0(embedding float[4])");
const ins = db.prepare("INSERT INTO vec_items(rowid, embedding) VALUES (?, ?)");
for (const [id, v] of [[1n,[.1,.1,.1,.1]],[2n,[.2,.2,.2,.2]],[3n,[.3,.3,.3,.3]]])
  ins.run(id, new Uint8Array(new Float32Array(v).buffer)); // 坑②：向量须转 Uint8Array(BLOB)
const q = new Uint8Array(new Float32Array([.2,.2,.2,.2]).buffer);
console.log(db.prepare(`SELECT rowid, distance FROM vec_items
  WHERE embedding MATCH ? ORDER BY distance LIMIT 2`).all(q));  // top-K
```

### 4. 版本事实小结
latest 0.1.9 / alpha 0.1.10-alpha.4；Node 24 支持（≥23.5.0）；ARM macOS 支持（`sqlite-vec-darwin-arm64@0.1.9` 在 optionalDependencies 中）。

## 二、iLink ClawBot `get_bot_qrcode`

### 1. 响应字段：`qrcode` 与 `qrcode_img_content` **两者皆有**，语义不同
- 一手来源（已解包 npm 包 `@tencent-weixin/openclaw-weixin@2.4.6` 的 `dist/src/auth/login-qr.js`）：
  - `qrcode` → 短时敏感凭据：代码里经 `redactToken` 脱敏后才写日志；并作为后续轮询参数 `ilink/bot/get_qrcode_status?qrcode=<qrcode>`（+可选 `verify_code`）。**不是给用户展示的图**。
  - `qrcode_img_content` → 二维码「链接」：日志记为「二维码链接」，代码直接把它传给 `qrcode-terminal.generate()` 渲染并打印为备用 URL。即用户可直接打开的二维码 URL。
- SiverKing Python 文档佐证：`qrcode_img_content` 通常是 `https://liteapp.weixin.qq.com/q/...`，**是 URL 不是 base64**（文档「踩坑 1：qrcode_img_content 是 URL 不是图片」）；`qrcode` 属敏感短时凭据、日志应脱敏。

### 2. 如何把二维码给到用户（v1 无图互传）
- 直接以**文本形式下发 `qrcode_img_content`（URL 字符串）**即可：它本身就是可打开的二维码页面/图片链接，无需二次请求取图。
- `qrcode` 留在内部作 `get_qrcode_status` 轮询用，不要外发（敏感）。
- 唯一后续请求是 `get_qrcode_status` 长轮询（状态：wait/scaned/need_verifycode/expired/binded_redirect/scaned_but_redirect/confirmed），与「取图」无关。

### 3. 请求形态确认（核对 #5 报告）
- 2.4.6 主流程 = **POST** `https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3`，JSON body **`{"local_token_list":[...]}`**（最多最近 10 个本地 bot_token，首次为空数组）——npm 包源码实证。
- SiverKing 文档：`2.4.6` 版本表记「POST 携带 local_token_list；**旧版 GET 只作兼容回退**」→ #5 报告中「GET 已过时」成立。

## 三、逐条 URL
- sqlite-vec npm 包/版本：https://www.npmjs.com/package/sqlite-vec （registry 元数据：https://registry.npmjs.org/sqlite-vec ，tarball https://registry.npmjs.org/sqlite-vec/-/sqlite-vec-0.1.9.tgz）
- 官方 Node/JS 文档：https://alexgarcia.xyz/sqlite-vec/js.html ；官方 Node 示例：https://github.com/asg017/sqlite-vec/blob/main/examples/simple-node2/demo.mjs
- Node `node:sqlite` 文档（loadExtension Added in v23.5.0/v22.13.0；allowExtension 默认 false）：https://nodejs.org/docs/latest-v24.x/api/sqlite.html
- openclaw 实证：allowExtension 坑 https://github.com/openclaw/openclaw/issues/77781 ；macOS OMIT_LOAD_EXTENSION https://github.com/openclaw/openclaw/issues/66977 ；改用 better-sqlite3 https://github.com/openclaw/openclaw/pull/90323
- better-sqlite3 API（.loadExtension）：https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md
- openclaw-weixin 2.4.6（login-qr.js 源码，发布产物即为一手来源）：https://www.npmjs.com/package/@tencent-weixin/openclaw-weixin （tarball：https://registry.npmjs.org/@tencent-weixin/openclaw-weixin/-/openclaw-weixin-2.4.6.tgz）
- SiverKing ClawBot API Python 文档：https://raw.githubusercontent.com/SiverKing/weixin-ClawBot-API/master/weixin-openclaw-api-py-docs.md （仓库 https://github.com/SiverKing/weixin-ClawBot-API ）