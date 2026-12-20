# magpie-maas

蚂蚁数科 **DTMaaS**（[maas.antdigital.com](https://maas.antdigital.com)）的 Magpie 供应商插件。

- 供应商 id：`dtmaas` → 模型 id 形如 `dtmaas/qwen3.8-max`
- 统一接入端点：`https://maas-api.antdigital.com/v1`（OpenAI 兼容 Chat Completions）
- 鉴权：DTMaaS API Key（`Authorization: Bearer <key>`）

## 功能

| 功能 | 说明 |
|---|---|
| API Key 登录 | 在 maas.antdigital.com 控制台「API Key」页面创建的 MaaS API Key；添加账号时先选择直连/代理，并可手动填写 `tenantId` + 控制台 Cookie（Docker / 网关模式） |
| **模型列表自动获取** | `provider.models` 实时调用 `GET https://maas-api.antdigital.com/v1/models`（Anthropic 兼容，支持游标分页 `after_id`）→ 自动映射 `display_name`、`max_input_tokens`、`max_tokens`、`created_at`；该接口不可用时回退 `GET https://maas-api.antdigital.com/compatible-mode/v1/models`（OpenAI 兼容，一次返回全量） |
| **剩余积分（Credits）** | `auth.usage` 调用 DTMaaS 控制台 `GET /api/v1/tenants/{tenantId}/credit/plan/overview`，返回总 Credits、剩余 Credits（`balance` 窗口，路由按它走）、本月已消费，以及每个生效套餐的已用/剩余 |
| 失败保护 | 模型列表全部失败时 `magpie.fellBack`，保留上一次的列表并注明原因；控制台 Cookie 失效（403）时给出提示，不把账号标记为失效 |

## 安装

从 npm 安装：

```sh
magpie plugin add @maodao/magpie-dtmaas
```

本地开发时也可以直接加载目录：

```powershell
# 在插件目录（本目录）执行：目录就地加载
& "C:\Users\zaocan\Desktop\magpie-windows-amd64.exe" plugin add .
```

装好后到 Magpie「模型 → 供应商」能看到「蚂蚁数科 DTMaaS」，点登录。登录信息由 Magpie 保存在配置目录的 `plugin-auth.json`（与 OpenCode 的 `auth.json` 格式相同）。

## 登录（两种方式）

### 1. DTMaaS API Key（可手动填写 Cookie / 租户 ID）

在 [maas.antdigital.com](https://maas.antdigital.com) 控制台 → API Key 页面创建，形如 `sk-...`。
保存后即可使用：`provider.models` 会自动拉取这个 Key 可访问的模型并刷新目录。

添加账号时，第一步会先选择网络方式，再输入 Key 等字段。网络选择会写入账号 metadata，之后该账号的模型列表、控制台验证和剩余积分请求都按这个选择执行：

- **直连**：插件的 DTMaaS 请求显式绕过 Magpie 配置的代理，直接访问 `maas.antdigital.com` / `maas-api.antdigital.com`。
- **走代理**：沿用 Magpie 为该供应商/账号配置的代理；没有单独配置时使用 Magpie 的全局代理。

需要显示「剩余积分」时，选「**DTMaaS API Key（可手动填写 Cookie）**」，会依次询问以下字段：

| 字段 | 是否必填 | 格式 | 获取方式 |
|---|---|---|---|
| `network` | 必选 | `direct`（直连）/ `proxy`（走代理） | 添加账号第一步选择；如果容器内代理会重置 `maas.antdigital.com` 连接，请选「直连」 |
| `apiKey` | 必填 | `sk-...`，单行、无空格 | [maas.antdigital.com](https://maas.antdigital.com) 控制台 → API Key 页面创建并复制 |
| `tenantId` | 与 Cookie 成对填写 | 单个 ID，不带引号、空格或 `tenantId:` 前缀 | 登录 `https://maas.antdigital.com/console/token-plan` → F12 → Console，执行 `JSON.parse(localStorage.getItem('dtmaas_user_info')||'{}').tenantId`（为空时取 `userId`） |
| `consoleCookie` | 与 `tenantId` 成对填写 | `name1=value1; name2=value2; ...`，单行、分号+空格分隔，不带 `Cookie:` 前缀 | 在同一已登录页面按 F12 → Network → 刷新 → 点任一 `maas.antdigital.com` 请求 → Headers → Request Headers，复制完整 Cookie 值（含 HttpOnly；不要用 `document.cookie`） |

- `tenantId` 和 `consoleCookie` 必须同时填写；只使用模型时两项都留空。
- 插件会先用 `credit/plan/overview` 验证，再保存到账号 metadata；验证失败会直接提示，不会写入坏 Cookie。
- 这条手动路径不依赖 `MAGPIE_PUBLIC_URL`、nginx 反代或本机登录助手，适用于 Docker / 网关模式。

### 2. 浏览器登录（专用无痕窗口，自动获取 Cookie / 租户 ID）— 用于「剩余积分」

`auth.usage` 的控制台接口是 Cookie 登录态（AntCloud IAM）。选「**浏览器登录（在当前电脑的浏览器打开）**」这个登录方式。

云端 Magpie 跑在 Linux 服务器上，不能也不该在服务器上启动 Chrome。流程是：

1. 按提示先选择网络方式（直连 / 走代理），再填一次 DTMaaS API Key（和 API Key 登录用同一个 Key，成功后合并到同一个账号）。
2. Magpie 在**你当前电脑的浏览器**打开插件提供的 `/__maas_login/start?state=…` 页面；
   该页面调用本机的 **magpie-maas 登录助手**（`http://127.0.0.1:37841/start`）。
3. 登录助手在你电脑上启动一个**全新的专用无痕 Chrome/Edge 窗口**
   （`--incognito` + 临时 `--user-data-dir`，不共用平时浏览器登录态），打开
   `https://maas.antdigital.com/console/token-plan`。
4. 你在这个无痕窗口里正常登录。登录成功后助手通过 Chrome DevTools Protocol 自动读取：
   - `Network.getCookies` → 控制台会话 Cookie（含 HttpOnly）
   - `localStorage['dtmaas_user_info']` → `tenantId`（缺省回退 `userId`）
5. 助手把 `{tenantId, cookie, email}` POST 回云端 Magpie 的 `/__maas_login/result`；插件的 `callback()`
   用 `credit/plan/overview` 验证后写入账号 metadata（`consoleCookie` / `tenantId`），返回 `accountId: tenantId`
   （Magpie 按 accountId 匹配账号，避免多个账号/重新登录时串号）。`auth.usage` 马上显示 **Credits 剩余**。
   无痕窗口自动关闭，**不需要手输验证码或粘贴 Cookie**。

> 需要更换控制台会话时，在「DTMaaS API Key（可手动填写 Cookie）」里重新填写 `tenantId` + `consoleCookie`；
> 如果只是切换直连/代理，在账号的「重新登录」里选择新的网络方式并让这两项留空，插件会保留该账号已有的控制台信息。

#### 本机登录助手

在用户电脑上运行（Node 18+，Windows 上会自动找已安装的 Chrome/Edge）：

```powershell
node client-helper/maas-login-helper.mjs
```

- 只监听 `127.0.0.1:37841`，不接受公网连接；CORS 只允许 Magpie 页面来源
- 日志：`%TEMP%\magpie-maas-login-helper.log`
- 可以加到 Windows 启动项（例如快捷方式放到 `shell:startup`）常驻；云端 Magpie 的登录页面
  会自动连它，不需要手动刷新或粘贴任何内容

#### 云端需要的配套

- 环境变量 `MAGPIE_PUBLIC_URL=https://<你的域名>:<端口>`，插件用它生成 `/__maas_login/start?state=…` 链接
- nginx 把 `/__maas_login/` 反代到插件在 `127.0.0.1:17842` 上开的登录中转服务（GET `/__maas_login/start`、POST `/__maas_login/result`）
- `MAGPIE_MAAS_RESULT_PORT` 可改结果服务端口（默认 17842）
- Docker / 网关模式下，如果 3425/3430 不能把 `/__maas_login/` 转发给插件，直接用「DTMaaS API Key（可手动填写 Cookie）」手动填 `tenantId` + `consoleCookie`。
- 若只是用模型，选「DTMaaS API Key（可手动填写 Cookie）」只填 Key 即可；浏览器登录只是多显示 Credits 余额。

登录后账号卡片会显示 **Credits 剩余**（`balance` 窗口，magpie 显示“剩余 N 积分”，路由按剩余数决定先后），
下面还带「本月已消费 Credits」和每个生效套餐的明细（套餐名 / 已用 / 总量 / 到期日）。

> 旧的 `browserLoginAuthorize`（本机 Chrome CDP 自动登录，无需助手）仍保留供本机 Magpie 使用，
> 但云端页面的登录按钮走的是上面的客户端助手流程。

## 免费模型标记

`/v1/models` 本身不带价格/免费信息。插件在刷新模型列表时还会请求 DTMaaS 模型市场公开接口：

```
GET https://maas.antdigital.com/api/v1/model-service/public/page-list?free=true&page=1&pageSize=100
```

`data.items[].name` 是当前「限时免费」的模型 id。命中的模型在 Magpie 的模型元数据里写：

- `free: true` → Magpie 的「免费」筛选/排序会把它当免费模型
- `tag: "限时免费"` → 模型选择器里显示小标签

免费接口失败时不会让整个模型列表失败，并保留上一次的免费标记；免费名单变化后下一次刷新会更新。

> 另：`/v1/models` 的 `limit` 上限是 100（传 200 会 HTTP 400）。0.1.3 已改为 `limit=100`，
> 所以能拿到官方模型列表里的 `display_name`、上下文长度和最大输出；之前只能回退到 compatible-mode 列表。

## 数据口径

- `credit/plan/overview` 返回的 `totalRemainingCredit` → 窗口 `Credits.balance`（数值保持原精度，供路由用）；
  `balanceText` 用最多 2 位小数显示，如 `8999.9913 → 8,999.99`（不再四舍五入成 `9,000`）。
- `totalCredit` → `Credits.limit`；`monthlyConsumedCredit` → 「本月已消费 Credits」（`0.0087 → 0.01 credits`）。
- `activePackages[]` → 每条一个 `aside` 窗口。真实接口没有 `usedCredit`，用 `totalCredit - remainingCredit` 算已用
  （如 `2000 - 1999.9913 = 0.0087`），显示 `1,999.99 / 2,000 credits`，并给出百分比。
- 到期：有 `expireTime` 用它，否则用 `expireDays` 按当前时间换算 `resetsAt`。
- 其它：`totalConsumedCredit`；Magpie 读 quota 本身会按需刷新（约 1 分钟内缓存，可在 Usage 页点刷新/`magpie quota refresh dtmaas` 强制重读）。

## 开发 / 测试

```powershell
node --test test.mjs
```

测试用 mock fetch 覆盖：Anthropic 分页模型列表、OpenAI 回退、两者全失败时的 `magpie.fellBack`、
credit overview → usage 映射、无 Cookie 提示、403 提示。

可选冒烟（需要本机 Chrome / Edge，会弹专用浏览器窗口，跑完自动关）：

```powershell
node smoke-browser-login.mjs   # 用 CDP 模拟登录态，验证能自动读到 tenantId + Cookie
```
