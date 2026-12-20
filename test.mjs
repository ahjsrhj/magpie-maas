import test from "node:test"
import assert from "node:assert/strict"
import MaasPlugin, { _internal } from "./index.mjs"

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

test("config 声明 dtmaas 供应商与 OpenAI 兼容接口", async () => {
  const hooks = await MaasPlugin({})
  const cfg = {}
  await hooks.config(cfg)
  assert.equal(cfg.provider.dtmaas.npm, "@ai-sdk/openai-compatible")
  assert.equal(cfg.provider.dtmaas.api, "https://maas-api.antdigital.com/v1")
  assert.equal(hooks.auth.provider, "dtmaas")
  assert.equal(hooks.provider.id, "dtmaas")
})

test("provider.models 走 Anthropic 兼容 /v1/models 并翻页、映射 limit/name", async () => {
  const seen = []
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init?.headers?.Authorization })
    const u = new URL(String(url))
    if (u.pathname.includes("/model-service/public/page-list")) {
      return jsonResponse({ success: true, data: { total: 1, items: [{ name: "m-one" }] } })
    }
    if (!u.searchParams.get("after_id")) {
      return jsonResponse({
        data: [
          { type: "model", id: "m-one", display_name: "Model One", created_at: "2026-08-01T00:00:00Z", max_input_tokens: 128000, max_tokens: 8192 },
        ],
        first_id: "m-one",
        last_id: "m-one",
        has_more: true,
      })
    }
    return jsonResponse({
      data: [
        { type: "model", id: "m-two", display_name: "Model Two", created_at: "2026-09-01T00:00:00Z", max_input_tokens: 256000, max_tokens: 16384 },
      ],
      first_id: "m-two",
      last_id: "m-two",
      has_more: false,
    })
  }
  try {
    const hooks = await MaasPlugin({})
    const out = await hooks.provider.models({ models: {} }, { auth: { type: "api", key: "sk-test" } })
    assert.deepEqual(Object.keys(out).sort(), ["m-one", "m-two"])
    assert.equal(out["m-one"].name, "Model One")
    assert.equal(out["m-one"].limit.context, 128000)
    assert.equal(out["m-one"].limit.output, 8192)
    assert.equal(out["m-one"].release_date, "2026-08-01")
    assert.equal(out["m-two"].limit.context, 256000)
    const apiCalls = seen.filter((s) => s.url.includes("/v1/models"))
    assert.equal(apiCalls.length, 2)
    assert.equal(new URL(apiCalls[0].url).searchParams.get("limit"), "100")
    assert.equal(apiCalls[0].auth, "Bearer sk-test")
    assert.match(apiCalls[1].url, /after_id=m-one/)
    assert.equal(out["m-one"].free, true)
    assert.equal(out["m-one"].tag, "限时免费")
    assert.equal(out["m-two"].free, undefined)
    assert.equal(out["m-two"].tag, undefined)
  } finally {
    globalThis.fetch = orig
  }
})

test("provider.models: 直连账号的模型列表和免费列表都显式直连", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), proxy: init?.proxy })
    if (String(url).includes("/model-service/public/page-list")) {
      return jsonResponse({ success: true, data: { total: 0, items: [] } })
    }
    return jsonResponse({ data: [{ id: "m-one", display_name: "Model One" }], has_more: false })
  }
  try {
    const hooks = await MaasPlugin({})
    const out = await hooks.provider.models({ models: {} }, {
      auth: { type: "api", key: "sk-test", metadata: { network: "direct" } },
    })
    assert.equal(out["m-one"].name, "Model One")
    assert.ok(seen.length >= 2)
    assert.ok(seen.every((x) => x.proxy === ""))
  } finally {
    globalThis.fetch = orig
  }
})

test("fetchFreeModelNames 读模型市场 ?free=true，并在 provider.models 中给免费模型标 free/tag", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url) => {
    seen.push(String(url))
    if (String(url).includes("/model-service/public/page-list")) {
      return jsonResponse({ success: true, data: { total: 2, items: [{ name: "free-model" }, { name: "LingDT-Decision-Fast-1.0" }] } })
    }
    return jsonResponse({ data: [
      { id: "free-model", display_name: "Free Model", max_input_tokens: 1000, max_tokens: 100 },
      { id: "paid-model", display_name: "Paid Model", max_input_tokens: 2000, max_tokens: 200 },
    ], has_more: false })
  }
  try {
    const names = await _internal.fetchFreeModelNames()
    assert.deepEqual([...names].sort(), ["free-model", "lingdt-decision-fast-1.0"])
    const freeUrl = new URL(seen.find((u) => u.includes("/model-service/public/page-list")))
    assert.equal(freeUrl.searchParams.get("free"), "true")
    assert.equal(freeUrl.searchParams.get("pageSize"), "100")

    const hooks = await MaasPlugin({})
    const out = await hooks.provider.models({ models: {} }, { auth: { type: "api", key: "sk-test" } })
    assert.equal(out["free-model"].free, true)
    assert.equal(out["free-model"].tag, "限时免费")
    assert.equal(out["paid-model"].free, undefined)
    assert.equal(out["paid-model"].tag, undefined)
  } finally {
    globalThis.fetch = orig
  }
})

test("免费接口失败时保留上次的免费标记，不影响模型列表刷新", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes("/model-service/public/page-list")) return jsonResponse({ error: "down" }, 500)
    return jsonResponse({ data: [{ id: "free-model", display_name: "Free Model" }], has_more: false })
  }
  try {
    const hooks = await MaasPlugin({})
    const prev = { models: { "free-model": { id: "free-model", name: "Free Model", free: true, tag: "限时免费" } } }
    const out = await hooks.provider.models(prev, { auth: { type: "api", key: "sk-test" } })
    assert.equal(out["free-model"].free, true)
    assert.equal(out["free-model"].tag, "限时免费")
  } finally {
    globalThis.fetch = orig
  }
})

test("provider.models 在 Anthropic 接口失败时回退 OpenAI compatible-mode 列表", async () => {
  const orig = globalThis.fetch
  const urls = []
  globalThis.fetch = async (url) => {
    urls.push(String(url))
    if (String(url).includes("/v1/models") && !String(url).includes("compatible-mode")) {
      return jsonResponse({ error: { message: "nope" } }, 404)
    }
    return jsonResponse({ object: "list", data: [{ id: "fallback-1", object: "model", created: 1754006400, owned_by: "system" }], has_more: false })
  }
  try {
    const hooks = await MaasPlugin({})
    const out = await hooks.provider.models({ models: {} }, { auth: { type: "api", key: "sk-test" } })
    assert.ok(urls.some((u) => u.includes("compatible-mode/v1/models")))
    assert.equal(out["fallback-1"].name, "fallback-1")
    assert.ok(out["fallback-1"].release_date)
  } finally {
    globalThis.fetch = orig
  }
})

test("provider.models 全部失败时标记 magpie.fellBack 并保留旧列表", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async () => jsonResponse({ error: { message: "boom" } }, 500)
  try {
    const hooks = await MaasPlugin({})
    const prev = { models: { old: { id: "old", name: "Old" } } }
    const out = await hooks.provider.models(prev, { auth: { type: "api", key: "sk-test" } })
    assert.equal(out[Symbol.for("magpie.fellBack")], true)
    assert.match(out[Symbol.for("magpie.fellBackWhy")], /模型列表获取失败/)
    assert.equal(out.old.name, "Old")
  } finally {
    globalThis.fetch = orig
  }
})

test("auth.usage 读控制台 credit plan overview 并给出 Credits 余额", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), cookie: init?.headers?.Cookie })
    return jsonResponse({
      success: true,
      data: {
        totalCredit: 100000,
        totalRemainingCredit: 72000,
        totalConsumedCredit: 28000,
        monthlyConsumedCredit: 1200,
        activePackages: [
          { packageDisplayName: "MaaS 进阶版 Credit 套餐", totalCredit: 100000, remainingCredit: 72000, usedCredit: 28000, expireTime: "2026-12-30" },
        ],
      },
    })
  }
  try {
    const hooks = await MaasPlugin({})
    const getAuth = async () => ({ type: "api", key: "sk-test", metadata: { consoleCookie: "sid=abc", tenantId: "tenant-1" } })
    const u = await hooks.auth.usage(getAuth)
    assert.equal(u.windows[0].name, "Credits")
    assert.equal(u.windows[0].balance, 72000)
    assert.equal(u.windows[0].balanceText, "72,000")
    assert.equal(u.windows[0].limit, 100000)
    assert.equal(u.plan, "Token Plan for Agent")
    assert.equal(seen[0].url, "https://maas.antdigital.com/api/v1/tenants/tenant-1/credit/plan/overview")
    assert.equal(seen[0].cookie, "sid=abc")
  } finally {
    globalThis.fetch = orig
  }
})

test("auth.usage 没有控制台 Cookie 时给出提示且不报错", async () => {
  const hooks = await MaasPlugin({})
  const u = await hooks.auth.usage(async () => ({ type: "api", key: "sk-test", metadata: {} }))
  assert.deepEqual(u.windows, [])
  assert.match(u.error, /浏览器登录/)
  assert.match(u.error, /手动填写 Cookie/)
})

test("auth.usage: 直连账号的剩余积分请求显式直连", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), proxy: init?.proxy })
    return jsonResponse({ success: true, data: { totalRemainingCredit: 123 } })
  }
  try {
    const hooks = await MaasPlugin({})
    const u = await hooks.auth.usage(async () => ({
      type: "api",
      key: "sk-test",
      metadata: { consoleCookie: "sid=abc", tenantId: "t-1", network: "direct" },
    }))
    assert.equal(u.windows[0].balance, 123)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].proxy, "")
  } finally {
    globalThis.fetch = orig
  }
})

test("auth.loader: 直连账号的模型请求显式直连，代理账号沿用 Magpie 代理", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (_url, init) => {
    seen.push(init?.proxy)
    return jsonResponse({ ok: true })
  }
  try {
    const hooks = await MaasPlugin({})
    const direct = await hooks.auth.loader(async () => ({ type: "api", key: "sk-test", metadata: { network: "direct" } }))
    await direct.fetch("https://maas-api.antdigital.com/v1/models", { headers: { Authorization: "Bearer sk-test" } })
    const proxy = await hooks.auth.loader(async () => ({ type: "api", key: "sk-test", metadata: { network: "proxy" } }))
    await proxy.fetch("https://maas-api.antdigital.com/v1/models", { headers: { Authorization: "Bearer sk-test" } })
    assert.deepEqual(seen, ["", undefined])
  } finally {
    globalThis.fetch = orig
  }
})

test("auth.methods: API Key 方式可手动填写 tenantId/Cookie；浏览器登录 oauth 仍保留", async () => {
  const hooks = await MaasPlugin({})
  const api = hooks.auth.methods.find((m) => m.type === "api")
  assert.ok(api)
  assert.match(api.label, /手动填写 Cookie/)
  assert.deepEqual(api.prompts.map((p) => p.key), ["network", "apiKey", "tenantId", "consoleCookie"])
  assert.deepEqual(api.prompts.map((p) => p.type), ["select", "password", "text", "password"])
  assert.deepEqual(api.prompts[0].options.map((o) => o.value), ["direct", "proxy"])
  assert.match(api.prompts[0].message, /网络/)
  assert.match(api.prompts[1].placeholder, /sk-\.\.\./)
  assert.match(api.prompts[2].placeholder, /localStorage/)
  assert.match(api.prompts[3].placeholder, /name1=value1; name2=value2/)
  assert.match(api.prompts[2].message, /dtmaas_user_info/)
  assert.match(api.prompts[3].message, /Network/)
  assert.match(api.prompts[1].validate(""), /API Key/)
  assert.equal(api.prompts[1].validate("sk-test"), null)
  assert.equal(api.prompts[2].validate(""), null)
  assert.equal(api.prompts[3].validate(""), null)
  assert.match(api.prompts[3].validate('{"sid":"abc"}'), /Cookie 格式/)
  assert.equal(typeof api.authorize, "function")
  const oauth = hooks.auth.methods.find((m) => m.type === "oauth")
  assert.ok(oauth)
  assert.match(oauth.label, /浏览器登录/)
  assert.deepEqual(oauth.prompts.map((p) => p.key), ["network", "apiKey"])
  assert.equal(oauth.prompts[0].type, "select")
  assert.equal(typeof oauth.authorize, "function")
})

test("manualApiKeyAuthorize: 只填 API Key 时可用模型且不请求控制台", async () => {
  const orig = globalThis.fetch
  let called = false
  globalThis.fetch = async () => {
    called = true
    return jsonResponse({ success: true, data: {} })
  }
  try {
    const hooks = await MaasPlugin({})
    const api = hooks.auth.methods.find((m) => m.type === "api")
    const out = await api.authorize({ apiKey: "sk-test" })
    assert.equal(out.type, "success")
    assert.equal(out.key, "sk-test")
    assert.equal(out.accountId, undefined)
    assert.deepEqual(out.metadata, { network: "proxy" })
    assert.equal(called, false)
  } finally {
    globalThis.fetch = orig
  }
})

test("manualApiKeyAuthorize: 重新登录切换网络时保留已有 tenantId/Cookie", async () => {
  const hooks = await MaasPlugin({})
  const api = hooks.auth.methods.find((m) => m.type === "api")
  const out = await api.authorize(
    { apiKey: "sk-new", network: "direct" },
    { account: { type: "api", key: "sk-old", metadata: { tenantId: "t-old", consoleCookie: "sid=old", email: "a@b.com" } } },
  )
  assert.equal(out.type, "success")
  assert.equal(out.key, "sk-new")
  assert.equal(out.accountId, "t-old")
  assert.deepEqual(out.metadata, {
    network: "direct",
    tenantId: "t-old",
    consoleCookie: "sid=old",
    email: "a@b.com",
  })
})

test("manualApiKeyAuthorize: 手动填写 tenantId+Cookie 后验证并写入 metadata", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), cookie: init?.headers?.Cookie, proxy: init?.proxy })
    return jsonResponse({ success: true, data: { totalRemainingCredit: 123 } })
  }
  try {
    const hooks = await MaasPlugin({})
    const api = hooks.auth.methods.find((m) => m.type === "api")
    const out = await api.authorize({
      apiKey: " sk-test ",
      network: "direct",
      tenantId: "'tenant-1'",
      consoleCookie: "Cookie: sid=abc; x=1",
    })
    assert.equal(out.type, "success")
    assert.equal(out.key, "sk-test")
    assert.equal(out.accountId, "tenant-1")
    assert.deepEqual(out.metadata, { consoleCookie: "sid=abc; x=1", tenantId: "tenant-1", network: "direct" })
    assert.equal(seen.length, 1)
    assert.match(seen[0].url, /\/tenants\/tenant-1\/credit\/plan\/overview$/)
    assert.equal(seen[0].cookie, "sid=abc; x=1")
    assert.equal(seen[0].proxy, "")
  } finally {
    globalThis.fetch = orig
  }
})

test("manualApiKeyAuthorize: 走代理时不显式设置 proxy，沿用 Magpie 代理", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ proxy: init?.proxy })
    return jsonResponse({ success: true, data: { totalRemainingCredit: 123 } })
  }
  try {
    const hooks = await MaasPlugin({})
    const api = hooks.auth.methods.find((m) => m.type === "api")
    const out = await api.authorize({ apiKey: "sk-test", network: "proxy", tenantId: "t-1", consoleCookie: "sid=abc" })
    assert.equal(out.type, "success")
    assert.equal(out.metadata.network, "proxy")
    assert.equal(seen.length, 1)
    assert.equal(seen[0].proxy, undefined)
  } finally {
    globalThis.fetch = orig
  }
})

test("manualApiKeyAuthorize: 校验必填项、成对填写和格式", async () => {
  const hooks = await MaasPlugin({})
  const api = hooks.auth.methods.find((m) => m.type === "api")

  const noKey = await api.authorize({})
  assert.equal(noKey.type, "failed")
  assert.match(noKey.error, /API Key/)

  const onlyTenant = await api.authorize({ apiKey: "sk-test", tenantId: "t-1" })
  assert.equal(onlyTenant.type, "failed")
  assert.match(onlyTenant.error, /必须同时填写/)

  const onlyCookie = await api.authorize({ apiKey: "sk-test", consoleCookie: "sid=abc" })
  assert.equal(onlyCookie.type, "failed")
  assert.match(onlyCookie.error, /必须同时填写/)

  const badTenant = await api.authorize({ apiKey: "sk-test", tenantId: '{"tenantId":"t"}', consoleCookie: "sid=abc" })
  assert.equal(badTenant.type, "failed")
  assert.match(badTenant.error, /tenantId 格式/)

  const badCookie = await api.authorize({ apiKey: "sk-test", tenantId: "t-1", consoleCookie: '{"sid":"abc"}' })
  assert.equal(badCookie.type, "failed")
  assert.match(badCookie.error, /Cookie 格式/)
})

test("manualApiKeyAuthorize: 控制台验证失败时返回 failed", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async () => jsonResponse({ success: false, errorMsg: "Forbidden", errorCode: 10002 }, 403)
  try {
    const hooks = await MaasPlugin({})
    const api = hooks.auth.methods.find((m) => m.type === "api")
    const out = await api.authorize({ apiKey: "sk-test", tenantId: "t-1", consoleCookie: "sid=abc" })
    assert.equal(out.type, "failed")
    assert.match(out.error, /控制台验证失败/)
  } finally {
    globalThis.fetch = orig
  }
})

test("manualApiKeyAuthorize: 代理重置连接时提示改选直连", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async () => {
    throw Object.assign(new TypeError("The socket connection was closed unexpectedly"), { code: "ECONNRESET" })
  }
  try {
    const hooks = await MaasPlugin({})
    const api = hooks.auth.methods.find((m) => m.type === "api")
    const out = await api.authorize({ apiKey: "sk-test", network: "proxy", tenantId: "t-1", consoleCookie: "sid=abc" })
    assert.equal(out.type, "failed")
    assert.match(out.error, /直连/)
  } finally {
    globalThis.fetch = orig
  }
})

test("auth.usage 遇到 403 时给出 cookie 失效提示", async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async () => jsonResponse({ success: false, errorMsg: "Forbidden", errorCode: 10002 }, 403)
  try {
    const hooks = await MaasPlugin({})
    const u = await hooks.auth.usage(async () => ({ type: "api", key: "sk-test", metadata: { consoleCookie: "sid=old", tenantId: "t" } }))
    assert.deepEqual(u.windows, [])
    assert.match(u.error, /403/)
  } finally {
    globalThis.fetch = orig
  }
})

test("_internal.usageFromOverview 支持没有 totalRemaining 时用 total-used 兜底", () => {
  const u = _internal.usageFromOverview({ totalCredit: 1000, totalConsumedCredit: 250 }, "t1")
  assert.equal(u.windows[0].name, "Credits")
  assert.equal(u.windows[0].limit, 1000)
  assert.equal(u.windows[0].amount, 250)
  assert.equal(u.windows[0].used, 25)
})

test("usageFromOverview 保留小数（8999.9913 → 8,999.99），并用 total-remaining 算套餐已用", () => {
  const u = _internal.usageFromOverview({
    totalCredit: 9000,
    totalRemainingCredit: 8999.9913,
    totalConsumedCredit: 0.0087,
    monthlyConsumedCredit: 0.0087,
    activePackages: [
      { packageDisplayName: "邀请奖励(被推荐人)", totalCredit: 2000, remainingCredit: 1999.9913, expireDays: 30 },
    ],
  }, "t1")
  assert.equal(u.windows[0].name, "Credits")
  assert.equal(u.windows[0].balance, 8999.9913)
  assert.equal(u.windows[0].balanceText, "8,999.99")
  assert.equal(u.windows[0].limit, 9000)
  assert.equal(u.windows[1].display, "0.01 credits")
  const pkg = u.windows[2]
  assert.equal(pkg.limit, 2000)
  assert.ok(pkg.amount > 0 && pkg.amount < 0.01)
  assert.equal(pkg.display, "1,999.99 / 2,000 credits")
  assert.ok(pkg.used > 0)
  assert.ok(pkg.resetsAt)
})

test("usageFromOverview 大额整数保持原格式，true zero 仍显示 0", () => {
  const u = _internal.usageFromOverview({ totalCredit: 13000, totalRemainingCredit: 13000, monthlyConsumedCredit: 0 }, "t1")
  assert.equal(u.windows[0].balanceText, "13,000")
  assert.equal(u.windows[1].display, "0 credits")
})

test("clientBrowserLoginAuthorize: oauth 返回 method=auto 的云端中转页面，不再让用户粘贴验证码", async () => {
  const hooks = await MaasPlugin({})
  const oauth = hooks.auth.methods.find((m) => m.type === "oauth")
  assert.equal(typeof oauth.authorize, "function")
  assert.match(oauth.label, /当前电脑的浏览器/)
  const flow = await oauth.authorize({ apiKey: "sk-test" })
  try {
    assert.equal(flow.method, "auto")
    assert.match(flow.url, /\/__maas_login\/start\?state=[0-9a-f]{32}$/)
    assert.match(flow.instructions, /无痕/)
    assert.match(flow.instructions, /自动读取/)
    assert.equal(typeof flow.callback, "function")
    const state = new URL(flow.url).searchParams.get("state")
    const page = await fetch(`http://127.0.0.1:${_internal.CLIENT_LOGIN_RESULT_PORT}/__maas_login/start?state=${state}`).then((r) => r.text())
    assert.match(page, /127\.0\.0\.1:37841\/start/)
    assert.match(page, /自动读取 Cookie/)
  } finally {
    _internal.stopClientLoginServer()
  }
})

test("clientBrowserLoginAuthorize.callback: 等本机助手回传 tenantId+cookie → 验证控制台后自动保存 metadata", async () => {
  const orig = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1:")) return orig(url, init)
    seen.push({ url: String(url), cookie: init?.headers?.Cookie, proxy: init?.proxy })
    return jsonResponse({ success: true, data: { totalRemainingCredit: 123 } })
  }
  try {
    const hooks = await MaasPlugin({})
    const oauth = hooks.auth.methods.find((m) => m.type === "oauth")
    const flow = await oauth.authorize({ network: "direct", apiKey: "sk-test" })
    const state = new URL(flow.url).searchParams.get("state")
    const pending = flow.callback(undefined, { signal: new AbortController().signal })
    const delivered = await fetch(`http://127.0.0.1:${_internal.CLIENT_LOGIN_RESULT_PORT}/__maas_login/result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state, tenantId: "t-1", cookie: "sid=abc; x=1", email: "a@b.com" }),
    }).then((r) => r.json())
    assert.equal(delivered.ok, true)
    const out = await pending
    assert.equal(out.type, "success")
    assert.equal(out.key, "sk-test")
    assert.equal(out.metadata.tenantId, "t-1")
    assert.equal(out.metadata.consoleCookie, "sid=abc; x=1")
    assert.equal(out.metadata.email, "a@b.com")
    assert.equal(out.metadata.network, "direct")
    assert.match(seen[0].url, /\/tenants\/t-1\/credit\/plan\/overview$/)
    assert.equal(seen[0].cookie, "sid=abc; x=1")
    assert.equal(seen[0].proxy, "")
    const again = await fetch(`http://127.0.0.1:${_internal.CLIENT_LOGIN_RESULT_PORT}/__maas_login/result`, {
      method: "POST",
      body: JSON.stringify({ state, tenantId: "t-1", cookie: "x" }),
    })
    assert.equal(again.status, 404)
  } finally {
    globalThis.fetch = orig
    _internal.stopClientLoginServer()
  }
})

test("clientBrowserLoginAuthorize.callback: 本机助手报错 / 未读到 Cookie 返回 failed", async () => {
  const hooks = await MaasPlugin({})
  const oauth = hooks.auth.methods.find((m) => m.type === "oauth")
  const flow = await oauth.authorize({ apiKey: "sk-test" })
  const state = new URL(flow.url).searchParams.get("state")
  const pending = flow.callback(undefined, { signal: new AbortController().signal })
  _internal.deliverClientLoginResult({ state, error: "没有等到登录" })
  const out = await pending
  assert.equal(out.type, "failed")
  assert.match(out.error, /浏览器登录失败/)
  _internal.stopClientLoginServer()
})

test("loginStartHtml 不包含让用户手动输入验证码的输入框，而是调用本机助手", () => {
  const html = _internal.loginStartHtml("a".repeat(32))
  assert.match(html, /127\.0\.0\.1:37841\/start/)
  assert.match(html, /不需要输入验证码/)
  assert.doesNotMatch(html, /<input/)
})
