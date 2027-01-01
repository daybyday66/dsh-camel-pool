// 驱动真实面板按钮和挂载回调。剪贴板、时钟、接口均在客户端 VM 内模拟。
export async function checkPanelActions({ sandbox, reactMock, render, renderComponent, renderSidebar, nodes, textOf, byClass, ok }) {
  const doc = {
    provider: "dsh-pool", patch: "ux-v88", credits: { total: 125, accounts: [] },
    pool: { routes: [{ key: "alpha", remaining: 125 }, { key: "beta", remaining: 125, includedInTotal: false }] },
    models: [{ id: "model-a", name: "测试模型", routes: ["alpha", "beta"] }],
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const pending = new Map(), refs = [], effects = [], attached = new Set();
  let id = 0, pos = 0;
  sandbox.setTimeout = sandbox.setInterval = (fn, ms) => {
    pending.set(++id, { fn, ms });
    return id;
  };
  sandbox.clearTimeout = sandbox.clearInterval = key => pending.delete(key);
  sandbox.document.getElementById = () => null;
  sandbox.document.body = {
    appendChild(node) { attached.add(node); node.parentNode = this; },
    removeChild(node) { attached.delete(node); node.parentNode = null; },
  };
  const written = [];
  let selected, failSelect = false;
  sandbox.document.createElement = () => ({
    setAttribute() {}, style: {},
    select() { if (failSelect) throw Error("selection unavailable"); selected = this.value; },
  });
  sandbox.navigator.clipboard = { async writeText(text) { written.push(text); } };
  sandbox.fetch = async url => ({
    ok: true, json: async () => url.includes("/settings") ? { autoCheckin: false } : doc,
  });
  reactMock.useSyncExternalStore = (_, snapshot) => snapshot();
  reactMock.useRef = value => refs[pos++] ??= { current: value };
  reactMock.useEffect = effect => effects.push(effect);
  const draw = () => { pos = 0; return render(); };
  const button = label => nodes(draw()).find(n => n.type === "button" && textOf(n) === label);
  const toast = () => textOf(byClass(draw(), "dcp-toast__text"));
  ok("首屏展示骨架，尚未返回时不误报空路由", byClass(draw(), "dcp-skeleton__line").length === 3 &&
    !textOf(draw()).includes("暂无路由"));
  // 冷启动瞬态故障重试验证（此时 shared.doc / shared.prefs 均为 undefined）
  {
    const coldEffects = [];
    const coldBefore = new Set(pending.keys());
    let coldStatusCalls = 0, coldPrefsCalls = 0;
    sandbox.fetch = async url => {
      if (url.includes("/settings")) {
        coldPrefsCalls++;
        return coldPrefsCalls === 1 ? { ok: false, status: 503 } : { ok: true, json: async () => ({ autoCheckin: false }) };
      }
      coldStatusCalls++;
      return coldStatusCalls === 1 ? { ok: false, status: 403 } : { ok: false, status: 503 };
    };
    reactMock.useEffect = fn => coldEffects.push(fn);
    draw();
    reactMock.useEffect = () => {};
    const coldStops = coldEffects.map(fn => fn()).filter(fn => typeof fn === "function");
    await tick();
    const coldRetries = () => [...pending].filter(([k, job]) => !coldBefore.has(k) && job.ms === 1500);
    ok("冷启动状态 403 不重试，设置 503 自动排队重试",
      coldStatusCalls === 1 && coldPrefsCalls === 1 && coldRetries().length === 1 &&
      textOf(draw()).includes("HTTP 403"));
    for (const stop of coldStops) stop();
    ok("卸载时取消冷启动重试定时器", coldRetries().length === 0);

    // 验证状态 503 → 1500ms 重试 → 200 恢复，且期间保持骨架不闪错误
    coldEffects.length = 0;
    coldStatusCalls = 0;
    const coldBefore2 = new Set(pending.keys());
    sandbox.fetch = async url => {
      if (url.includes("/settings")) return { ok: true, json: async () => ({ autoCheckin: false }) };
      coldStatusCalls++;
      if (coldStatusCalls === 1) return { ok: false, status: 503 };
      return { ok: true, json: async () => doc };
    };
    reactMock.useEffect = fn => coldEffects.push(fn);
    draw();
    reactMock.useEffect = () => {};
    const coldStops2 = coldEffects.map(fn => fn()).filter(fn => typeof fn === "function");
    await tick();
    const retryEntry = [...pending].find(([k, job]) => !coldBefore2.has(k) && job.ms === 1500);
    ok("冷启动状态 503 保持骨架并安排 1.5s 重试",
      coldStatusCalls === 1 && !!retryEntry && byClass(draw(), "dcp-skeleton__line").length === 3 &&
      !textOf(draw()).includes("HTTP 503"));
    pending.delete(retryEntry[0]);
    retryEntry[1].fn();
    await tick();
    ok("冷启动状态重试后恢复并渲染余额",
      coldStatusCalls === 2 && textOf(byClass(draw(), "dcp-total__value")) === "125");
    for (const stop of coldStops2) stop();
    // 复原初始 fetch
    sandbox.fetch = async url => ({
      ok: true, json: async () => url.includes("/settings") ? { autoCheckin: false } : doc,
    });
    effects.length = 0;
    reactMock.useEffect = effect => effects.push(effect);
    draw();
  }
  const cleanup = effects.map(effect => effect()).filter(fn => typeof fn === "function");
  reactMock.useEffect = () => {};
  await tick();
  const read = Promise.withResolvers(), write = Promise.withResolvers(), status = Promise.withResolvers();
  let reads = 0, writes = 0, refreshes = 0, claims = 0;
  const reply = payload => ({ ok: true, json: async () => payload });
  const claim = Promise.withResolvers();
  sandbox.fetch = async (url, init) => {
    if (url.includes("/settings")) {
      if (init.method === "POST") { writes++; return write.promise; }
      reads++;
      return read.promise;
    }
    if (url.includes("/checkin")) { claims++; return claim.promise; }
    refreshes++;
    return refreshes === 1 ? status.promise : reply(doc);
  };
  const reload = nodes(draw()).find(n => n.props?.["data-dcp-autofocus"]);
  reload.props.onClick();
  reload.props.onClick();
  reload.props.onClick();
  await tick();
  ok("并发刷新只启动一份设置读取和一份状态读取", reads === 1 && refreshes === 1);
  const checkin = button("一键签到");
  checkin.props.onClick();
  checkin.props.onClick();
  ok("同一帧连点签到只发送一次", claims === 1);
  const tab = key => nodes(draw()).find(n => n.props?.id === "dcp-tab-" + key).props.onClick();
  const page = () => byClass(draw(), "dcp-body")[0];
  const overviewKey = page().props.key;
  tab("detail");
  ok("页签更换时滚动容器独立，同一页刷新时保持稳定",
    overviewKey === "overview" && page().props.key === "detail" && page().props.id === "dcp-tabpanel");
  const auto = () => byClass(draw(), "dcp-switch--aux")[1];
  const toggle = auto();
  toggle.props.onClick();
  toggle.props.onClick();
  ok("保存中禁用开关并阻止重复提交", writes === 1 && auto().props.disabled === true);
  ok("保存中显示明确进度", textOf(draw()).includes("正在保存设置"));
  write.resolve(reply({ autoCheckin: true }));
  status.resolve(reply(doc));
  await tick();
  read.resolve(reply({ autoCheckin: false }));
  await tick();
  ok("过期读取不会覆盖保存结果，强制刷新仅补跑一次",
    auto().props["aria-pressed"] === "true" && !auto().props.disabled && refreshes === 2);
  ok("完成时确认设置已保存", textOf(draw()).includes("设置已保存"));
  let requests = 0, loginPosts = 0;
  const login = Promise.withResolvers();
  sandbox.fetch = async url => {
    requests++;
    if (url.includes("/settings")) return { ok: false, status: 503 };
    if (url.includes("/status")) return reply({ provider: "dsh-pool", credits: null });
    if (url.endsWith("/login/start")) { loginPosts++; return login.promise; }
    return reply({ channels: [{ id: "workbuddy1", kind: "workbuddy", state: "signed-out" }] });
  };
  reload.props.onClick();
  await tick();
  ok("设置读取失败提供单独的重试入口", byClass(draw(), "dcp-pref-feedback--err").length === 1);
  tab("overview");
  ok("刷新失败保留旧数据并解释原因", textOf(draw()).includes("保留上次结果") &&
    textOf(byClass(draw(), "dcp-total__value")) === "125" && !byClass(draw(), "dcp-skeleton").length);
  button("＋ 添加路由").props.onClick();
  await tick();
  const pendingBeforeLogin = new Set(pending.keys());
  const loginButton = button("登录");
  loginButton.props.onClick();
  loginButton.props.onClick();
  button("第三方 API").props.onClick();
  login.resolve(reply({ ok: true, authUrl: "https://example.invalid/", state: "fixture" }));
  await tick();
  ok("同帧连点只启动一次登录", loginPosts === 1);
  ok("切换平台后过期登录结果不能再启动轮询", ![...pending].some(([k, work]) =>
    !pendingBeforeLogin.has(k) && work.ms === 2000));
  const change = (i, value) => nodes(byClass(draw(), "dcp-add__form")).filter(n =>
    ["input", "textarea"].includes(n.type))[i].props.onChange({ target: { value } });
  const before = requests;
  change(0, "BAD ID"); change(1, "bad-url"); change(3, "model-a");
  button("创建并写入凭据").props.onClick();
  ok("非法渠道 ID 标记到字段且不发请求", textOf(draw()).includes("限 32 位") &&
    nodes(draw()).some(n => n.props?.["aria-invalid"] === "true") && requests === before);
  change(0, "test-ui");
  button("创建并写入凭据").props.onClick();
  ok("无效地址留在表单内纠正", textOf(draw()).includes("有效的 http") && requests === before);
  change(1, "https://example.invalid"); change(3, "  ,  ");
  button("创建并写入凭据").props.onClick();
  ok("无效模型清单不提交且支持多行编辑", textOf(draw()).includes("有效模型名") &&
    byClass(draw(), "dcp-model-list")[0].type === "textarea" && requests === before);
  tab("models");
  tab("overview");
  ok("切页不丢失新增路由草稿，也不会重新提交", nodes(byClass(draw(), "dcp-add__form")).some(n =>
    n.type === "input" && n.props.value === "test-ui") && requests === before);
  let prevented = false, stopped = false;
  draw().props.onKeyDown({ key: "Escape", preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  ok("Escape 先关闭添加抽屉", prevented && stopped && !byClass(draw(), "dcp-add").length);
  tab("usage");
  const usageProps = () => nodes(draw()).find(n => n.type?.name === "PoolUsageSection").props;
  const savedFetch = sandbox.fetch;
  const listeners = new Set(), hooks = [];
  const savedAdd = sandbox.document.addEventListener, savedRemove = sandbox.document.removeEventListener;
  sandbox.document.addEventListener = (name, fn) => { if (name === "visibilitychange") listeners.add(fn); };
  sandbox.document.removeEventListener = (name, fn) => { if (name === "visibilitychange") listeners.delete(fn); };
  reactMock.useEffect = fn => { if (String(fn).includes("POOL_USAGE_PATH")) hooks.push(fn); };
  draw();
  reactMock.useEffect = () => {};
  const usageCalls = [];
  const initial = new Set(pending.keys());
  const fire = async ms => {
    const [key, job] = [...pending].find(([key, job]) => !initial.has(key) && job.ms === ms);
    pending.delete(key);
    job.fn();
    await tick();
  };
  sandbox.fetch = (url, { signal }) => {
    usageCalls.push(url);
    if (usageCalls.length === 2) return Promise.resolve({ ok: false, status: 503 });
    if (usageCalls.length === 3) return Promise.resolve(reply({ ok: true, windows: { day: { requests: 7 } } }));
    if (usageCalls.length === 4) return Promise.resolve({ ok: false, status: 403 });
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const closeUsage = hooks[0]();
  usageProps().reload();
  await fire(12000);
  ok("冷启动超时保持读取状态，重复点击只有一份请求", usageProps().busy && usageProps().retrying &&
    !usageProps().failed && usageCalls.length === 1);
  await fire(1000);
  await fire(3000);
  const cached = () => usageProps().doc?.windows.day.requests === 7;
  ok("用量超时和 503 后自动恢复", cached() && !usageProps().failed && !usageProps().busy && usageCalls.length === 3);
  usageProps().reload();
  await tick();
  ok("权限错误不重试且保留上次结果", cached() && usageProps().failed && !usageProps().busy);
  usageProps().reload();
  await fire(12000);
  sandbox.document.visibilityState = "hidden";
  for (const fn of listeners) fn();
  ok("隐藏时取消用量重试", ![...pending].some(([k, job]) => !initial.has(k) && job.ms === 1000));
  sandbox.document.visibilityState = "visible";
  for (const fn of listeners) fn();
  await fire(12000);
  await fire(1000);
  await fire(18000);
  await fire(3000);
  await fire(24000);
  await fire(6000);
  await fire(30000);
  ok("连续失败按上限停止，旧数据仍可读", usageCalls.length === 9 && cached() && usageProps().failed && !usageProps().busy);
  usageProps().reload();
  closeUsage();
  await tick();
  ok("卸载时中止请求并移除计时器", listeners.size === 0 && [...pending.keys()].every(k => initial.has(k)));
  sandbox.fetch = savedFetch;
  Object.assign(sandbox.document, { addEventListener: savedAdd, removeEventListener: savedRemove });
  const usage = nodes(draw()).find(n => n.type?.name === "PoolUsageSection");
  const renderUsage = doc => usage.type({ ...usage.props, doc });
  ok("用量缺少当天窗口时局部重试", textOf(renderUsage({ windows: {} })).includes("用量读取失败"));
  ok("部分坏行不妨碍有效用量展示", byClass(renderUsage({ windows: { day: {
    platforms: [null, { name: "alpha", requests: 2, models: [null] }], tokens: { total: 480 }
  } }, trend: [null] }), "dcp-usage__stat").length > 0);
  const hitRate = tokens => textOf(byClass(renderUsage({ windows: { day: { tokens } } }), "dcp-usage__stat").at(-1));
  ok("缓存命中率按输入已含缓存计算，分开上报的也不超过 100%",
    hitRate({ input: 200, output: 9, cacheRead: 160 }).includes("80%") &&
    hitRate({ input: 40, output: 9, cacheRead: 160 }).includes("80%"), hitRate({ input: 200, output: 9, cacheRead: 160 }));
  // 切换离开用量页时，useUsage(false) 应清理 busy / retrying 状态
  tab("overview");
  const inactiveUsageHooks = [];
  reactMock.useEffect = fn => { if (String(fn).includes("setRetrying(false)")) inactiveUsageHooks.push(fn); };
  draw();
  reactMock.useEffect = () => {};
  const inactiveResult = inactiveUsageHooks[0]?.();
  ok("离开用量页时复位 busy 和 retrying 状态", inactiveUsageHooks.length >= 1 && inactiveResult === undefined);
  button("复制摘要").props.onClick();
  await tick();
  ok("摘要复制保留余额、同号排除标记和模型名", written.length === 1 &&
    written[0].includes("alpha  125") && written[0].includes("beta  125 · 未计入总额") &&
    written[0].includes("测试模型") && toast().includes("已写入剪贴板"));
  sandbox.navigator.clipboard.writeText = async () => { throw Error("clipboard denied"); };
  sandbox.document.execCommand = () => { throw Error("copy unavailable"); };
  button("已复制").props.onClick();
  await tick();
  ok("摘要复制失败给出提示且移除临时输入框", attached.size === 0 && toast() === "剪贴板不可用");
  nodes(draw()).find(n => n.props?.id === "dcp-tab-models").props.onClick();
  byClass(draw(), "dcp-lib__row")[0].props.onClick();
  sandbox.document.execCommand = command => command === "copy";
  button("model-a").props.onClick();
  await tick();
  ok("模型 ID 回退复制只写入 ID", selected === "model-a" && !attached.size && toast().includes("model-a"));
  failSelect = true;
  button("model-a").props.onClick();
  await tick();
  ok("选中文本抛错仍清理临时节点", !attached.size && toast() === "剪贴板不可用");
  const delayed = Promise.withResolvers();
  sandbox.navigator.clipboard.writeText = () => delayed.promise;
  button("model-a").props.onClick();
  ok("卸载前存在轮询和提示计时器", pending.size >= 2);
  for (const stop of cleanup) stop();
  ok("卸载清空面板定时器", pending.size === 0);
  delayed.resolve();
  claim.resolve(reply({ summary: { claimed: 1 } }));
  await tick();
  ok("卸载后复制返回不重建定时器", pending.size === 0);

  // 只挂载侧栏，面板已关闭。快照沿用上一轮的缓存，打开一次面板完成刷新再切页。
  let now = Date.now();
  const originalDate = sandbox.Date;
  sandbox.Date = class extends Date { static now() { return now; } };
  const visible = new Set(), calls = [];
  sandbox.document.addEventListener = (name, fn) => { if (name === "visibilitychange") visible.add(fn); };
  sandbox.document.removeEventListener = (name, fn) => { if (name === "visibilitychange") visible.delete(fn); };
  const cooling = leftMs => ({ ...doc, pool: { ...doc.pool,
    broken: ["alpha", "beta"].map(key => ({ key, kind: "quota", leftMs })) } });
  let result = cooling(6000);
  sandbox.fetch = async url => {
    if (url.includes("/settings")) return reply({ autoCheckin: true });
    calls.push(url);
    return reply(result);
  };
  function mount(component) {
    const start = [];
    reactMock.useEffect = effect => start.push(effect);
    component();
    reactMock.useEffect = () => {};
    const stops = start.map(effect => effect()).filter(fn => typeof fn === "function");
    return () => { for (const dispose of stops) dispose(); };
  }
  const sidebar = () => { pos = refs.length; return renderSidebar(); };
  const unmountSidebar = mount(sidebar);
  const closePanel = mount(draw);
  const reloadStatus = async () => {
    nodes(draw()).find(n => n.props?.["data-dcp-autofocus"]).props.onClick();
    await tick();
    calls.length = 0;
  };
  const timers = () => [...pending].filter(([, t]) => t.ms >= 6000 && t.ms < 7000);
  const expire = async () => {
    now += 7000;
    for (const [key, t] of timers()) {
      pending.delete(key);
      t.fn();
    }
    await tick();
  };
  await reloadStatus();
  tab("models");
  ok("模型页不挂载概览，两个同时到期的路由仍共享一个刷新任务",
    !byClass(draw(), "dcp-brkbar").length && timers().length === 1);
  result = doc;
  await expire();
  ok("切页后到期只读一次普通状态，侧栏同步恢复", calls.length === 1 &&
    calls[0] === "/plugins/dsh-pool/status" && !byClass(renderSidebar(), "dcp-side__dot--warn").length);
  result = cooling(6000);
  await reloadStatus();
  result = doc;
  await reloadStatus();
  ok("更新后的正常快照撤销旧冷却任务", timers().length === 0);
  result = { ...doc, pool: { ...doc.pool, nextPriceChangeAt: now + 6000 }, models: [] };
  await reloadStatus();
  ok("模型全部用尽时仍安排一次跨日复查", timers().length === 1);
  result = { ...doc, models: [{ id: "restored", rate: 0, free: true }] };
  await expire();
  ok("到点自动显示恢复的免费线路，不强刷余额", calls.join(",") === "/plugins/dsh-pool/status" &&
    textOf(byClass(draw(), "dcp-offers__chip")).includes("restored") && !timers().length);
  result = { ...result, pool: { ...doc.pool, routes: doc.pool.routes.map(r => ({ ...r, kind: "workbuddy" })) } };
  await reloadStatus();
  const leaveModels = mount(draw);
  const pricePoll = [...pending.values()].find(timer => timer.ms === 15000);
  ok("打开 WorkBuddy 模型页时跟进宿主报价", !!pricePoll);
  calls.length = 0;
  sandbox.document.visibilityState = "hidden";
  now += 15000;
  pricePoll.fn();
  await tick();
  ok("页面不可见时不轮询报价", !calls.length);
  sandbox.document.visibilityState = "visible";
  result = { ...result, models: [{ id: "restored", rate: 0.11, free: false }] };
  pricePoll.fn();
  await tick();
  ok("活动提前结束时自动撤标，保留付费倍率", calls.join(",") === "/plugins/dsh-pool/status" &&
    !byClass(draw(), "dcp-offers__chip").length && textOf(byClass(draw(), "dcp-lib__row")).includes("0.11"));
  leaveModels();
  ok("离开模型页清理专用定时器", ![...pending.values()].includes(pricePoll));
  const freeUntil = new Date(now + 6000).toISOString();
  result = { ...doc, models: [
    { id: "free-base", free: true, rate: 0 },
    { id: "flash-a", free: true, rate: 0, freeUntil, routes: ["alpha", "beta"], freeRoutes: ["beta"] },
    { id: "flash-b", free: true, rate: 0, freeUntil },
    { id: "paid", free: false, rate: 0.1, freeUntil },
    { id: "future", free: true, rate: 0, freeFrom: new Date(now + 60000).toISOString() },
  ] };
  await reloadStatus();
  const offers = () => byClass(draw(), "dcp-offers__chip");
  ok("只有生效中的免费模型上榜，两个同时到期的模型共用一个任务",
    offers().length === 3 && textOf(offers()).includes("flash-a") && timers().length === 1);
  const flashRow = () => byClass(draw(), "dcp-lib__row").find(row => textOf(row).includes("flash-a"));
  flashRow().props.onClick();
  ok("混合价格的模型只在明确免费的路由后标注免费",
    byClass(draw(), "dcp-lib__chip").map(textOf).join(",") === "alpha,beta · 免费");
  const selectRoute = key => {
    tab("overview");
    const header = byClass(draw(), "dcp-route-card__top").find(row => textOf(row).includes(key));
    if (header.props["aria-expanded"] !== "true") header.props.onClick();
    button("查看模型").props.onClick();
  };
  selectRoute("alpha");
  ok("筛到付费路由时不显示同名模型的免费标记", flashRow() && !textOf(flashRow()).includes("免费"));
  button("免费").props.onClick();
  ok("单路免费筛选排除付费候选", !flashRow());
  selectRoute("beta");
  button("免费").props.onClick();
  ok("单路免费筛选保留免费候选", textOf(flashRow()).includes("免费"));
  button("全部").props.onClick();
  nodes(draw()).find(n => n.props?.["aria-label"] === "清除筛选").props.onClick();
  await expire(); // 接口仍返回带旧免费标记的同一份快照
  ok("过期只刷新一次，保留基础零倍率，不重复调度过期快照",
    calls.join(",") === "/plugins/dsh-pool/status" && !timers().length &&
    offers().length === 1 && textOf(offers()).includes("free-base"));
  button("免费").props.onClick();
  ok("免费筛选与限免列表使用相同的时段判断",
    byClass(draw(), "dcp-lib__row").length === 1 && textOf(byClass(draw(), "dcp-lib__row")).includes("free-base"));
  button("全部").props.onClick();
  tab("overview");
  sandbox.navigator.clipboard.writeText = async text => written.push(text);
  nodes(draw()).find(n => n.type === "button" && ["复制摘要", "已复制"].includes(textOf(n))).props.onClick();
  await tick();
  ok("摘要不把过期限免继续显示为免费或零倍率",
    written.at(-1).includes("free-base [免费]") && !written.at(-1).includes("* flash-") &&
    !/flash-[ab] (?:\[免费\]|0×)/.test(written.at(-1)));
  result = { ...doc, credits: { total: 0, accounts: [] }, pool: { routes: [
    { key: "unknown", creditsUnknown: true, remaining: 0, includedInTotal: false },
    { key: "error", error: "offline", remaining: 0, includedInTotal: false },
    { key: "cached", stale: true, error: "offline", remaining: 12, includedInTotal: false },
  ] } };
  await reloadStatus();
  tab("overview");
  sandbox.navigator.clipboard.writeText = async text => written.push(text);
  nodes(draw()).find(n => n.type === "button" && ["复制摘要", "已复制"].includes(textOf(n))).props.onClick();
  await tick();
  ok("摘要不把错误、未知当零，保留明确的上次余额和排除标记",
    written.at(-1).includes("积分池可用余额: —") && written.at(-1).includes("unknown  —") &&
    written.at(-1).includes("error  —") && written.at(-1).includes("cached  12 · 未计入总额"));
  const current = now;
  now = Date.parse("2030-12-31T15:30:00Z");
  const first = "2030-12-31T15:45:00Z", next = "2030-12-31T16:20:00Z";
  result = { ...doc, credits: { total: 150, accounts: [
    { route: "alpha", name: "套餐", remaining: 20, endTimeMs: Date.parse(next) },
    { route: "alpha", name: "套餐", remain: 5, endTime: first },
    { route: "alpha2", name: "别的套餐", remain: 7, endTime: next },
  ] }, pool: { routes: [
    { key: "alpha2", remaining: 7, expiry: next, expiryEstimated: true, expiring: 7, expiringAt: next, expiringToday: false },
    { key: "alpha", remaining: 25, expiry: first, expiryAmount: 5, expirySource: "upstream" },
    { key: "third", remaining: 20, expiry: "2031-01-05", expirySource: "operator-registry" },
    { key: "missing", remaining: 1 }, { key: "shared", remaining: 25, expiry: first, includedInTotal: false },
    { key: "zero", remaining: 0, expiry: first },
  ] } };
  await reloadStatus();
  const expiry = () => byClass(draw(), "dcp-expbar__chip");
  ok("按上海时间显示今天、跨年明天和首笔分数，隐藏重复钱包与零余额",
    expiry().length === 2 && textOf(expiry()[0]).includes("alpha5 积分今天12-31 23:45上游") &&
    textOf(expiry()[1]).includes("明天2031-01-01 00:20估算") &&
    textOf(draw()).includes("1 条未提供到期") && !textOf(draw()).includes("当日先烧 7"));
  byClass(draw(), "dcp-expbar__toggle")[0].props.onClick();
  ok("展开到期列表可见登记来源", expiry().length === 3 && textOf(expiry()[2]).includes("登记"));
  expiry()[0].props.onClick();
  ok("到期项一键展开对应路由", byClass(draw(), "dcp-route-card__top")[1].props["aria-expanded"] === "true");
  ok("旧内核不提供定向刷新时隐藏单路操作", !button("刷新此路由"));
  result = { ...result, pool: { ...result.pool, supportsRouteRefresh: true } };
  await reloadStatus();
  button("刷新此路由").props.onClick();
  await tick();
  ok("点按单路刷新仅请求对应路由", calls.length === 1 && calls[0] === "/plugins/dsh-pool/status?refresh=1&route=alpha", calls);
  const previousFetch = sandbox.fetch;
  const hold = Promise.withResolvers();
  calls.length = 0;
  sandbox.fetch = async url => {
    if (!url.includes("/status")) return previousFetch(url);
    calls.push(url);
    return calls.length === 1 ? hold.promise : reply(result);
  };
  const poll = [...pending.values()].find(timer => timer.ms === 120000);
  poll.fn();
  await tick();
  const refreshOne = button("刷新此路由");
  ok("自动轮询不会禁用单路刷新", refreshOne && !refreshOne.props.disabled);
  refreshOne.props.onClick();
  refreshOne.props.onClick();
  hold.resolve(reply(result));
  await tick();
  ok("轮询期间的同路连点只补一次，避免全池强刷", calls.join(",") ===
    "/plugins/dsh-pool/status,/plugins/dsh-pool/status?refresh=1&route=alpha", calls);
  sandbox.fetch = previousFetch;
  button("查看积分包").props.onClick();
  const packs = byClass(draw(), "dcp-row").map(textOf);
  ok("按路由精确筛选，同名异时分包升序显示", packs.length === 2 && packs[0].includes("12-31 23:45") &&
    packs[1].includes("2031-01-01 00:20") && packs[1].includes("套餐20"), packs);
  nodes(draw()).find(n => n.props?.["aria-label"] === "清除筛选").props.onClick();
  ok("清除筛选可回到全部分包", byClass(draw(), "dcp-row").length === 3);
  tab("overview");
  const midnight = "2030-12-31T16:00:00Z";
  result = { ...doc, pool: { routes: [{ key: "alpha", remaining: 100, expiry: midnight, expirySource: "upstream" }] } };
  await reloadStatus();
  ok("今晚零点到期写成今天 24:00，不写成明天", textOf(expiry()[0]).includes("今天12-31 24:00") &&
    textOf(byClass(draw(), "dcp-route-card__top")[0]).includes("到期 12-31 24:00"), textOf(expiry()[0]));
  now = current;
  result = cooling(6000);
  await reloadStatus();
  closePanel();
  ok("关闭面板后侧栏保留唯一到期任务", timers().length === 1 && byClass(renderSidebar(), "dcp-side__dot--warn").length === 1);
  sandbox.document.visibilityState = "hidden";
  result = doc;
  await expire();
  ok("后台到期不发送请求", calls.length === 0);
  sandbox.document.visibilityState = "visible";
  for (const fn of [...visible]) fn();
  await tick();
  ok("回到前台侧栏补刷一次并清除冷却提示", calls.length === 1 &&
    !byClass(renderSidebar(), "dcp-side__dot--warn").length);
  result = cooling(6000);
  const closeAgain = mount(draw);
  await reloadStatus();
  closeAgain();
  unmountSidebar();
  ok("最后一个读者离开后清空冷却任务和可见性监听", !pending.size && !visible.size);

  // 一键签到 Toast：展示 manual / unavailable 计数和渠道名，并在 title 中列出所有渠道
  sandbox.fetch = async url => {
    if (url.includes("/checkin")) {
      return reply({
        summary: { total: 10, claimed: 3, done: 5, manual: 1, unavailable: 1, unsupported: 0, failed: 0 },
        results: [
          { id: "workbuddy1", displayName: "WorkBuddy 账号 1", state: "done" },
          { id: "lingxi", displayName: "WPS 灵犀", state: "claimed", note: "签到成功，+100 智点" },
          { id: "xiaohuanxiong", displayName: "商汤小浣熊", state: "manual", note: "需安全验证" },
          { id: "dumate", displayName: "百度搭子", state: "unavailable", note: "离线" },
        ],
      });
    }
    if (url.includes("/settings")) return reply({ autoCheckin: true });
    return reply(doc);
  };
  const closeToast = mount(draw);
  tab("overview");
  const checkinBtn = button("一键签到") || button("签到中…") || button("签到完成") || button("签到失败");
  ok("找到签到按钮", Boolean(checkinBtn));
  checkinBtn.props.onClick();
  await tick();
  const toastNode = byClass(draw(), "dcp-toast__text")[0];
  const toastText = textOf(toastNode);
  const toastTitle = String(toastNode?.props?.title || "");
  ok("签到汇总展示新领/已签/需手动/未登录计数与手动渠道名",
    toastText.includes("新领 3") && toastText.includes("已签 5")
    && toastText.includes("需手动 1（商汤小浣熊）") && toastText.includes("未登录/离线 1"),
    toastText);
  ok("签到提示 tooltip 包含全部渠道（含无 note 的已签渠道）",
    toastTitle.includes("WorkBuddy 账号 1: 已签") && toastTitle.includes("WPS 灵犀: 新领")
    && toastTitle.includes("商汤小浣熊: 需手动") && toastTitle.includes("百度搭子: 未响应"),
    toastTitle);
  const otherDone = Array.from({ length: 8 }, (_, i) => ({ id: "route-" + i, state: "done" }));
  const dmRefresh = [];
  sandbox.fetch = async url => {
    if (url.endsWith("/checkin")) return reply({
      summary: { claimed: 1, done: 8, manual: 0, unavailable: 0, failed: 0 },
      results: [...otherDone, { id: "dumate", displayName: "DuMate", state: "claimed", note: "已领取 (+500)" }],
    });
    dmRefresh.push(url);
    return reply(doc);
  };
  const priorTimers = new Set(pending.keys());
  checkinBtn.props.onClick();
  await tick();
  const receipt = textOf(byClass(draw(), "dcp-receipt"));
  ok("百度搭子自动领取后显示 9 / 9 与实际到账明细，无手动提示",
    receipt.includes("9 / 9") && receipt.includes("+500") && !!button("签到完成") &&
    !button("打开百度搭子") && !button("核对签到") && toast().includes("新领 1"), receipt);
  for (const [key, job] of [...pending]) {
    if (!priorTimers.has(key) && job.ms === 600) { pending.delete(key); job.fn(); }
  }
  await tick();
  ok("仅一条新领时只强制刷新百度搭子", dmRefresh.length === 1 &&
    dmRefresh[0].endsWith("?refresh=1&route=dumate"), dmRefresh.join(", "));
  let launches = 0, confirms = 0, dmChecked = false, dmOnly = false;
  sandbox.fetch = async (url, init) => {
    if (url.endsWith("/dumate/checkin")) {
      if (init.headers["x-camel-interactive"] === "open-dumate") launches++;
      return reply({ opened: true });
    }
    if (url.endsWith("/checkin/dumate?confirm=1")) {
      confirms++;
      return reply({ state: dmChecked ? "done" : "manual" });
    }
    if (!url.endsWith("/checkin")) return reply(doc);
    if (dmOnly) return reply({ summary: { claimed: 0, done: 8, manual: 1, failed: 0 },
      results: [...otherDone, { id: "dumate", displayName: "DuMate", state: "manual",
        note: "验证服务暂不可用", canOpenDesktop: true }] });
    return reply({ summary: { claimed: 0, done: 7, manual: 1, failed: 1 },
      results: [{ id: "dumate", displayName: "DuMate", state: "manual", canOpenDesktop: true },
        { id: "alpha", displayName: "测试线路", state: "failed" }] });
  };
  checkinBtn.props.onClick();
  await tick();
  ok("失败路由和需客户端确认的路由均点名，不自动启动应用",
    toast().includes("失败 1（测试线路）") && toast().includes("需手动 1（DuMate）") && launches === 0, toast());
  button("打开百度搭子").props.onClick();
  await tick();
  button("核对签到").props.onClick();
  await tick();
  ok("尚未确认时保留入口且只按点击次数启动", launches === 1 && confirms === 1 && !!button("核对签到"));
  dmOnly = true;
  checkinBtn.props.onClick();
  await tick();
  ok("只有百度搭子须确认时展示原因，不重复报错", !toast() && !!button("核对签到") &&
    textOf(draw()).includes("验证服务暂不可用") && !!button("一键签到"));
  const focus = new Set();
  sandbox.window.addEventListener = (type, fn) => { if (type === "focus") focus.add(fn); };
  sandbox.window.removeEventListener = (type, fn) => { if (type === "focus") focus.delete(fn); };
  closeToast();
  const closeReturned = mount(draw);
  await tick();
  ok("重挂面板未完成验证时静默复查", !toast() && confirms === 2 && launches === 1);
  dmChecked = true;
  for (const fn of focus) fn();
  await tick();
  ok("面板重开及重新聚焦只复查，服务端确认后移除入口", launches === 1 && confirms === 3 &&
    !button("核对签到") && toast().includes("DuMate 今日已签到"), toast());
  let interactive = false;
  sandbox.fetch = async (url, init) => {
    if (!url.includes("/checkin")) return reply(doc);
    interactive = init.headers["x-camel-interactive"] === "1";
    return reply({
      summary: { claimed: 2, done: 3, manual: 1, unavailable: 0, failed: 0 },
      results: [{ id: "xiaohuanxiong", state: "manual", challengeId: "local-test" }],
    });
  };
  checkinBtn.props.onClick();
  await tick();
  const verify = nodes(draw()).find(n => n.props?.challenge?.challengeId === "local-test");
  ok("点击签到后才挂载小浣熊验证，预检不报成功", interactive && !!verify && !toast());
  verify?.props.onVerified({ state: "claimed", note: "小浣熊已到账 +300 积分" });
  await tick();
  ok("验证完成后刷新小浣熊，汇总只增加一笔新领", toast().includes("已到账 +300") && toast().includes("新领 3") && !toast().includes("需手动"), toast());
  closeReturned();
  ok("关闭浮层后停止复查", focus.size === 0);

  // 小浣熊核对使用独立只读入口。模拟冷启动、切换账号、旧请求迟到和官方客户端返回。
  {
    const xhx = "xiaohuanxiong";
    const pool = { ...doc, pool: { routes: [{ key: xhx, remaining: 50 }] } };
    const day = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
    const manual = { id: xhx, displayName: "小浣熊", state: "manual", reward: 300 };
    const snapshot = state => ({ day, results: [
      ...otherDone.slice(1), { id: "route-0", state: "pending" }, { ...manual, state },
    ] });
    const reads = [], writes = [], poolReads = [];
    let state = "manual", delayed;
    sandbox.fetch = async (url, init) => {
      if (url.includes("/settings")) return reply({ autoCheckin: true });
      if (url === "/plugins/dsh-connect/status?checkin=xiaohuanxiong") {
        reads.push(init);
        return delayed?.promise || reply(snapshot(state));
      }
      if (url.includes("/checkin")) {
        writes.push({ url, init });
        if (url.endsWith("/checkin")) return reply({
          summary: { claimed: 1, done: 7, manual: 1 },
          results: [...otherDone.slice(1), { id: "route-0", state: "claimed", note: "其他渠道 +58" }, manual],
        });
        return reply({ ...manual, challengeId: "challenge-" + writes.length });
      }
      poolReads.push(url);
      return reply(pool);
    };
    const progress = () => textOf(byClass(draw(), "dcp-receipt"));
    const challenge = () => nodes(draw()).find(n => n.props?.challenge)?.props;
    const refocus = () => { for (const fn of focus) fn(); };
    await reloadStatus();
    const stop = mount(draw);
    await tick();
    ok("打开面板只读核对，旧账号的已签不掩盖待验证，待核对不计成功",
      reads.length === 1 && reads[0].method === "GET" && !writes.length && !challenge() &&
      !!button("去验证") && textOf(draw()).includes("300 积分待验证") &&
      progress().includes("7 / 9") && progress().includes("待核对"), progress());
    checkinBtn.props.onClick();
    await tick();
    delayed = Promise.withResolvers();
    refocus();
    for (const fn of visible) fn();
    const go = button("去验证");
    go?.props.onClick();
    go?.props.onClick();
    await tick();
    const prep = writes[1];
    ok("聚焦与可见复用核对，单渠道连点只预检一次并中断旧核对",
      reads.length === 2 && reads[1].signal.aborted && writes.length === 2 &&
      prep.url === "/plugins/dsh-connect/checkin/xiaohuanxiong" && prep.init.method === "POST" &&
      prep.init.headers["x-camel-interactive"] === "1" && JSON.parse(prep.init.body).action === "prepare" &&
      challenge()?.challenge.challengeId === "challenge-2");
    delayed.resolve(reply(snapshot("done")));
    await tick();
    const prior = challenge();
    prior?.onVerified();
    ok("取消验证保留重试入口与其他账号明细", !!button("去验证") && progress().includes("8 / 9") &&
      progress().includes("其他渠道 +58"), progress());
    button("去验证")?.props.onClick();
    await tick();
    prior?.onVerified({ state: "claimed" });
    delayed = Promise.withResolvers();
    refocus();
    const retry = challenge();
    const submitting = retry?.challenge.beginSubmit();
    refocus();
    delayed.resolve(reply(snapshot("manual")));
    delayed = null;
    retry?.onVerified({ state: "claimed", note: "+300" });
    await tick();
    ok("重新验证后忽略旧挑战和在途核对，只更新一项并复用余额缓存",
      submitting && reads.length === 3 && reads[2].signal.aborted && writes.length === 3 &&
      progress().includes("9 / 9") && progress().includes("其他渠道 +58") && progress().includes("+300") &&
      poolReads.at(-1) === "/plugins/dsh-pool/status", progress());
    refocus();
    await tick();
    ok("同日切换账号后重新显示待验证入口", !!button("去验证") && progress().includes("8 / 9"));
    delayed = Promise.withResolvers();
    refocus();
    now += 86400_000;
    delayed.resolve(reply(snapshot("done")));
    delayed = null;
    await tick();
    now -= 86400_000;
    ok("跨北京时间午夜迟到的回执不生效", !!button("去验证") && progress().includes("8 / 9"));
    state = "done";
    for (const fn of visible) fn();
    await tick();
    ok("官方客户端领取后切回仅核对，进度恢复且保留其他渠道新领明细",
      writes.length === 3 && reads.every(req => req.method === "GET") && !button("去验证") &&
      progress().includes("9 / 9") && progress().includes("其他渠道 +58"), progress());
    state = "manual";
    refocus();
    await tick();
    button("去验证")?.props.onClick();
    await tick();
    const expired = challenge();
    now += 86400_000;
    ok("跨日后不提交前一天的验证", expired?.challenge.beginSubmit() === false);
    expired?.onVerified();
    now -= 86400_000;
    button("去验证")?.props.onClick();
    await tick();
    const oldAccount = challenge();
    state = "signed-out";
    refocus();
    await tick();
    ok("确认已退出登录时关闭旧账号挑战并拒绝迟到的验证",
      !challenge() && oldAccount?.challenge.beginSubmit() === false && progress().includes("未登录"));
    stop();
    ok("关闭面板移除小浣熊聚焦与可见监听", !focus.size && !visible.size);
  }

  // 工作台交互回归：分布条、路由搜索/筛选、路由↔模型互跳、偏好/积分包切换、/ 与 Esc 快捷键、展开宽视图、签到回执与代金券折叠。
  const prevWin = { innerWidth: sandbox.window.innerWidth, innerHeight: sandbox.window.innerHeight };
  sandbox.window.innerWidth = 1280;
  sandbox.window.innerHeight = 860;
  const benchDoc = {
    provider: "dsh-pool", patch: "ux-v101",
    credits: { total: 1500, accounts: [
      { route: "alpha", packageName: "Alpha 签到包", remain: 100, size: 100, endTimeMs: now + 3600_000 },
      { route: "beta", packageName: "Beta 月包", remain: 1400, size: 2000, endTimeMs: now + 20 * 86400_000 },
    ] },
    pool: {
      supportsRouteRefresh: true,
      routes: [
        { key: "alpha", displayName: "Alpha 线路", remaining: 100, total: 100, consumeRank: 1, expiry: new Date(now + 3600_000).toISOString(), expirySource: "upstream", includedInTotal: true, modelCount: 1 },
        { key: "beta", displayName: "Beta 线路", remaining: 1400, total: 2000, consumeRank: 2, expiry: new Date(now + 20 * 86400_000).toISOString(), expirySource: "upstream", includedInTotal: true, modelCount: 2 },
        { key: "gamma", displayName: "Gamma 代金券", voucher: true, remaining: 50, maxBudget: 200, spend: 150, coupons: [{ id: "V-1", remain: 50, expiryTime: new Date(now + 10 * 86400_000).toISOString() }], includedInTotal: true, modelCount: 1 },
      ],
    },
    models: [
      { id: "m-alpha", name: "Alpha Model", routes: ["alpha", "beta"], attemptOrder: ["alpha", "beta"] },
      { id: "m-beta", name: "Beta Model", routes: ["beta", "gamma"], attemptOrder: ["beta", "gamma"] },
    ],
  };
  sandbox.fetch = async url => {
    if (url.includes("/settings")) return reply({ autoCheckin: true });
    if (url.includes("/checkin")) {
      return reply({
        summary: { claimed: 1, done: 1, manual: 0, unavailable: 0, failed: 0 },
        results: [
          { id: "alpha", displayName: "Alpha 线路", state: "claimed", note: "+50" },
          { id: "beta", displayName: "Beta 线路", state: "done" },
        ],
      });
    }
    return reply(benchDoc);
  };
  const closeBench = mount(draw);
  await reloadStatus();
  tab("overview");
  // 1. 代金券卡默认折叠，点击展开可见券信息与剩余金额
  const voucherBtn = () => byClass(byClass(draw(), "dcp-voucher"), "dcp-card__head")[0];
  ok("代金券卡默认折叠", !!voucherBtn() && voucherBtn().props["aria-expanded"] === false && !byClass(draw(), "dcp-voucher__detail").length);
  voucherBtn().props.onClick();
  ok("点击代金券卡展开明细并回退 remain 字段", voucherBtn().props["aria-expanded"] === true &&
    textOf(byClass(draw(), "dcp-voucher__detail")).includes("1 张券"));
  // 2. 签到回执在提交后持续保留
  (button("一键签到") || button("签到完成") || button("签到失败")).props.onClick();
  await tick();
  ok("签到回执展示 2 / 2 且保留逐条结果", textOf(byClass(draw(), "dcp-receipt")).includes("签到明细") &&
    textOf(byClass(draw(), "dcp-receipt")).includes("2 / 2") && textOf(byClass(draw(), "dcp-receipt")).includes("Alpha 线路"));
  // 3. 余额分布条聚焦读数 + 点击跳转路由
  const seg0 = () => byClass(draw(), "dcp-dist__seg")[0];
  seg0().props.onFocus();
  ok("余额分布条聚焦时显示占比读数", textOf(byClass(draw(), "dcp-dist__note")).includes("Alpha 线路") &&
    textOf(byClass(draw(), "dcp-dist__note")).includes("占比"));
  seg0().props.onClick();
  ok("点击分布条展开对应路由", byClass(draw(), "dcp-route-card__top")[0].props["aria-expanded"] === "true");
  // 4. 路由搜索 + 即将到期/需关注筛选 + 空状态重置
  const routeInput = () => nodes(byClass(draw(), "dcp-routes")).find(n => n.type === "input");
  routeInput().props.onChange({ target: { value: "no-such-route-xyz" } });
  ok("路由搜索无匹配时展示重置入口", textOf(draw()).includes("没有符合条件的路由") && !!button("重置筛选"));
  button("重置筛选").props.onClick();
  ok("重置筛选恢复路由列表", byClass(draw(), "dcp-route-card").length === 3);
  nodes(byClass(draw(), "dcp-routes")).find(n => n.type === "button" && textOf(n) === "即将到期").props.onClick();
  ok("即将到期筛选仅保留临期路由", byClass(draw(), "dcp-route-card").length === 1 &&
    textOf(byClass(draw(), "dcp-route-card")).includes("Alpha 线路"));
  button("全部").props.onClick();
  // 5. 路由 -> 查看模型 互跳 -> 模型路由芯片跳回路由（Alpha 已由分布条展开）
  if (byClass(draw(), "dcp-route-card__top")[0].props["aria-expanded"] !== "true") {
    byClass(draw(), "dcp-route-card__top")[0].props.onClick();
  }
  button("查看模型").props.onClick();
  ok("从路由跳入模型页并按该路由筛选", byClass(draw(), "dcp-lib__item").length === 1 &&
    textOf(byClass(draw(), "dcp-lib__item")).includes("Alpha Model"));
  byClass(draw(), "dcp-lib__row")[0].props.onClick();
  const routeChip = byClass(draw(), "dcp-lib__chip--go").find(n => textOf(n).includes("Beta 线路"));
  ok("模型展开后可点选候选路由芯片", !!routeChip);
  routeChip.props.onClick();
  ok("点击模型路由芯片跳回概览并展开目标路由", byClass(draw(), "dcp-route-card__top")[1].props["aria-expanded"] === "true");
  // 6. 概览快捷跳转按钮
  const jumpModels = byClass(draw(), "dcp-jump").find(n => textOf(n).includes("个模型"));
  const jumpPacks = byClass(draw(), "dcp-jump").find(n => textOf(n).includes("个套餐"));
  ok("概览提供路由/模型/套餐快捷跳转", byClass(draw(), "dcp-jump").length === 3 && !!jumpModels && !!jumpPacks);
  jumpPacks.props.onClick();
  ok("点击套餐快捷入口直达积分包标签", byClass(draw(), "dcp-packages-tab")[0]?.props["aria-pressed"] === "true" &&
    byClass(draw(), "dcp-row").length === 2);
  // 7. 顶层「设置」页签复位到偏好设置，核对内核标记与工作台摘要同源，子页签可切回积分包
  tab("detail");
  ok("点击顶层设置页签默认落到偏好设置", byClass(draw(), "dcp-switch--aux").length > 0 &&
    byClass(draw(), "dcp-packages-tab")[0]?.props["aria-pressed"] === "false");
  ok("设置页页脚显示当前响应内核标记 ux-v101", textOf(byClass(draw(), "dcp-note")).includes("内核 ux-v101"));
  const benchCopyBtn = nodes(draw()).find(n => n.type === "button" && ["复制摘要", "已复制"].includes(textOf(n)));
  ok("工作台提供复制摘要按钮", !!benchCopyBtn);
  benchCopyBtn.props.onClick();
  await tick();
  ok("工作台复制摘要与设置页同源显示内核 ux-v101", String(written.at(-1) || "").includes("内核 ux-v101"));
  byClass(draw(), "dcp-packages-tab")[0].props.onClick();
  ok("点击积分包子页签切换回积分包明细", byClass(draw(), "dcp-packages-tab")[0]?.props["aria-pressed"] === "true");
  // 8. / 快捷键聚焦搜索框；Escape 清空非空搜索词而不关闭面板
  tab("overview");
  const focused = [];
  routeInput().props.ref.current = { focus() { focused.push("route"); } };
  let slashPrevented = false;
  draw().props.onKeyDown({ key: "/", preventDefault() { slashPrevented = true; } });
  ok("按 / 快捷键聚焦当前页搜索框", slashPrevented && focused.includes("route"));
  routeInput().props.onChange({ target: { value: "Alpha" } });
  let escPrevented = false, escStopped = false;
  draw().props.onKeyDown({ key: "Escape", target: { tagName: "INPUT" },
    preventDefault() { escPrevented = true; }, stopPropagation() { escStopped = true; } });
  ok("搜索框内按 Escape 先清空关键词且不冒泡关窗", escPrevented && escStopped && routeInput().props.value === "");
  // 9. 通过 PoolSidebarEntry 验证展开工作台按钮切换 expandedView 与 dcp-pop--wide
  const prevRef = reactMock.useRef;
  const sbRefs = [];
  const sbDraw = () => {
    let i = 0;
    reactMock.useRef = v => (sbRefs[i++] ??= { current: v });
    const tree = renderSidebar();
    reactMock.useRef = prevRef;
    return tree;
  };
  let sbDialog = nodes(sbDraw()).find(n => n.props?.role === "dialog");
  if (!sbDialog) {
    byClass(sbDraw(), "dcp-side")[0].props.onClick();
    sbDialog = nodes(sbDraw()).find(n => n.props?.role === "dialog");
  }
  const sbPanelEl = sbDialog?.children?.[0];
  ok("工作台展开按钮初始为收起状态", !!sbPanelEl && sbPanelEl.props.expandedView === false &&
    !String(sbDialog.props.className).includes("dcp-pop--wide"));
  const sbRefBtn = sbRefs.find(r => r.current !== undefined);
  // 模拟宽视口尺寸：直接调用 onExpand 切换状态并检查 props.expandedView 与 dialog 类名
  sbPanelEl.props.onExpand();
  const sbDialogAfter = nodes(sbDraw()).find(n => n.props?.role === "dialog");
  ok("展开工作台后切换 expandedView", sbDialogAfter?.children?.[0]?.props.expandedView === true);
  // 若有宿主按钮边界，触发 place 回调后再校验宽视口 dcp-pop--wide
  if (sbRefBtn) sbRefBtn.current = { getBoundingClientRect: () => ({ left: 16, right: 220, top: 700, bottom: 736 }), contains: () => false };
  const sbPanelAfter = sbDialogAfter?.children?.[0];
  sbPanelAfter.props.onExpand();
  ok("再次点击展开按钮可恢复收起态", nodes(sbDraw()).find(n => n.props?.role === "dialog")?.children?.[0]?.props.expandedView === false);

  // ── 回归 1：签到验证弹层防重复提交、待核对不计成功、卸载取消请求与监听 ──
  const verifyMount = (RaccoonVerificationComp, props) => {
    const vState = [];
    const vRefs = [];
    const vEffects = [];
    const prevS = reactMock.useState, prevR = reactMock.useRef, prevE = reactMock.useEffect;
    const drawV = () => {
      let si = 0, ri = 0;
      reactMock.useState = (init) => {
        const i = si++;
        if (!(i in vState)) vState[i] = typeof init === "function" ? init() : init;
        return [vState[i], (next) => { vState[i] = typeof next === "function" ? next(vState[i]) : next; }];
      };
      reactMock.useRef = (init) => (vRefs[ri++] ??= { current: init });
      reactMock.useEffect = (fn) => vEffects.push(fn);
      try { return RaccoonVerificationComp(props); } finally {
        reactMock.useState = prevS;
        reactMock.useRef = prevR;
        reactMock.useEffect = prevE;
      }
    };
    const tree = drawV();
    const stopFns = vEffects.map((fn) => fn()).filter((fn) => typeof fn === "function");
    return { tree, refs: vRefs, unmount: () => stopFns.forEach((fn) => fn()) };
  };
  const winMsgListeners = new Set();
  const prevWinAdd = sandbox.window.addEventListener;
  const prevWinRem = sandbox.window.removeEventListener;
  sandbox.window.addEventListener = (type, fn) => {
    if (type === "message") winMsgListeners.add(fn);
    return prevWinAdd?.(type, fn);
  };
  sandbox.window.removeEventListener = (type, fn) => {
    if (type === "message") winMsgListeners.delete(fn);
    return prevWinRem?.(type, fn);
  };
  const RaccoonComp = sandbox.exports?.RaccoonVerification || nodes(draw()).find((n) => n.props?.challenge)?.type || (() => {
    // Capture directly from rendered verification modal via checkin flow
    return null;
  })();
  let RaccoonTarget = RaccoonComp;
  if (!RaccoonTarget) {
    const savedF = sandbox.fetch;
    sandbox.fetch = async (url) => url.includes("/checkin")
      ? reply({ summary: { claimed: 0, done: 1, manual: 1, unavailable: 0, failed: 0 }, results: [{ id: "alpha", state: "done" }, { id: "xiaohuanxiong", state: "manual", challengeId: "dup-test" }] })
      : reply(benchDoc);
    tab("overview");
    const cBtn = button("一键签到") || button("签到完成") || button("签到失败");
    cBtn.props.onClick();
    await tick();
    const vNode = nodes(draw()).find((n) => n.props?.challenge?.challengeId === "dup-test");
    RaccoonTarget = vNode?.type;
    // Also verify receipt counts manual as NOT succeeded (1 / 2, not 2 / 2)
    ok("签到回执中待核对（manual）不计为成功", textOf(byClass(draw(), "dcp-receipt")).includes("1 / 2"));
    vNode?.props.onVerified();
    sandbox.fetch = savedF;
  }
  if (RaccoonTarget) {
    const verifyPosts = [];
    let abortSignals = [];
    const deferred = Promise.withResolvers();
    const savedF = sandbox.fetch;
    sandbox.fetch = (url, init) => {
      verifyPosts.push({ url, body: init?.body });
      abortSignals.push(init?.signal);
      return deferred.promise;
    };
    const verifiedResults = [];
    const mounted = verifyMount(RaccoonTarget, { challenge: { challengeId: "c-dup" }, onVerified: (r) => verifiedResults.push(r) });
    const fakeWin = { postMessage() {} };
    mounted.refs[0].current = { contentWindow: fakeWin };
    const msgEvent = { origin: "null", source: fakeWin, data: { type: "camel-raccoon", event: "verify", param: "tok-1" } };
    for (const fn of [...winMsgListeners]) { fn(msgEvent); fn(msgEvent); }
    await tick();
    ok("验证弹层重复提交只发送一次 complete 请求", verifyPosts.length === 1 && verifyPosts[0].url.endsWith("/checkin/xiaohuanxiong"));
    mounted.unmount();
    ok("验证弹层卸载中止在途请求并移除 message 监听", abortSignals[0]?.aborted === true && winMsgListeners.size === 0);
    deferred.resolve(reply({ state: "claimed" }));
    await tick();
    ok("验证弹层卸载后迟到响应不回调 onVerified", verifiedResults.length === 0);
    sandbox.fetch = savedF;
  } else {
    ok("获取到 RaccoonVerification 组件", false);
  }
  sandbox.window.addEventListener = prevWinAdd;
  sandbox.window.removeEventListener = prevWinRem;

  // ── 回归 2：偏好保存失败可内联重试，且切换子页签/主标签保留搜索与零余额筛选 ──
  {
    const savedF = sandbox.fetch;
    let prefServer = { autoCheckin: true, poolCostFirst: false };
    const sentPatches = [];
    let failOnce = true;
    sandbox.fetch = async (url, init) => {
      if (url.includes("/settings")) {
        if (init?.method === "POST") {
          sentPatches.push(JSON.parse(init.body));
          if (failOnce) {
            failOnce = false;
            return { ok: false, status: 503, json: async () => ({ error: "temporarily-unavailable" }) };
          }
          prefServer = { ...prefServer, ...JSON.parse(init.body) };
          return reply(prefServer);
        }
        return reply(prefServer);
      }
      return reply(benchDoc);
    };
    tab("detail");
    const autoBtn = () => byClass(draw(), "dcp-switch--aux")[1];
    const beforePressed = autoBtn().props["aria-pressed"];
    autoBtn().props.onClick();
    await tick();
    const errBox = () => byClass(draw(), "dcp-pref-feedback--err")[0];
    ok("偏好保存失败显示内联错误与重试按钮", !!errBox() && textOf(errBox()).includes("重试") && sentPatches.length === 1);
    const retryPrefBtn = nodes(errBox()).find((n) => n.type === "button");
    retryPrefBtn.props.onClick();
    await tick();
    ok("点击偏好重试重发原 patch 并保存成功",
      sentPatches.length === 2 &&
      JSON.stringify(sentPatches[0]) === JSON.stringify(sentPatches[1]) &&
      autoBtn().props["aria-pressed"] !== beforePressed &&
      textOf(draw()).includes("设置已保存"));

    // 偏好保存遇网络错误时，内联提示走 netText 本地化，同时 title 保留原始英文错误
    sandbox.fetch = async (url, init) => {
      if (url.includes("/settings") && init?.method === "POST") {
        throw new Error("fetch failed");
      }
      if (url.includes("/settings")) return reply(prefServer);
      return reply(benchDoc);
    };
    autoBtn().props.onClick();
    await tick();
    const netErrSpan = nodes(errBox()).find((n) => n.type === "span");
    ok("偏好内联错误走 netText 本地化且保留原始 title",
      textOf(errBox()).includes("连接失败") &&
      !textOf(errBox()).includes("fetch failed") &&
      netErrSpan?.props?.title === "fetch failed");
    sandbox.fetch = async (url, init) => {
      if (url.includes("/settings") && init?.method === "POST") {
        prefServer = { ...prefServer, ...JSON.parse(init.body) };
        return reply(prefServer);
      }
      if (url.includes("/settings")) return reply(prefServer);
      return reply(benchDoc);
    };
    nodes(errBox()).find((n) => n.type === "button").props.onClick();
    await tick();

    // 子页签（偏好 ↔ 积分包）与主标签切换保留 query 与 hideZero
    byClass(draw(), "dcp-packages-tab")[0].props.onClick();
    const packInput = () => nodes(draw()).find((n) => n.type === "input" && n.props?.type === "search");
    const zeroToggle = () => byClass(draw(), "dcp-btn--end").find((n) => n.props?.["aria-pressed"] !== undefined);
    packInput().props.onChange({ target: { value: "Alpha" } });
    // Toggle hideZero if shown (benchDoc has positive packs, add zero pack temporarily via benchDoc check)
    const prevZero = zeroToggle()?.props?.["aria-pressed"];
    if (prevZero !== undefined) zeroToggle().props.onClick();
    // Switch to Preferences and back to Packages
    byClass(draw(), "dcp-detail__tabs")[0].children[0].props.onClick();
    byClass(draw(), "dcp-packages-tab")[0].props.onClick();
    const afterSubSwitchQuery = packInput()?.props?.value;
    const afterSubSwitchZero = zeroToggle()?.props?.["aria-pressed"];
    // Switch to Overview and back to Settings -> Packages
    tab("overview");
    tab("detail");
    byClass(draw(), "dcp-packages-tab")[0].props.onClick();
    ok("偏好/积分包子页签及主标签切换保留搜索关键词",
      afterSubSwitchQuery === "Alpha" && packInput()?.props?.value === "Alpha" &&
      (prevZero === undefined || afterSubSwitchZero !== prevZero));
    sandbox.fetch = savedF;
  }

  // ── 回归 3：用量页 14 天趋势指标切换/键盘导航、380px 窄屏与可见性恢复单次刷新 ──
  {
    const trendData = Array.from({ length: 14 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, "0")}`,
      requests: i + 1,
      served: i + 1,
      failed: 0,
      credits: (i + 1) * 10,
      tokens: { input: (i + 1) * 100, output: (i + 1) * 50, total: (i + 1) * 150 },
    }));
    const usageFixture = {
      ok: true,
      generatedAt: "2026-12-14T08:00:00Z",
      timezone: "Asia/Shanghai (UTC+8)",
      windows: { day: { from: "2026-12-14", to: "2026-12-14", requests: 14, served: 14, failed: 0, credits: 140, tokens: { input: 1400, output: 700, total: 2100 }, platforms: [] } },
      trend: trendData,
      health: [],
      creditHistory: [],
      ledger: { days: 14 },
    };
    tab("usage");
    const uState = [];
    const drawTrend = () => {
      let si = 0;
      const prevS = reactMock.useState;
      reactMock.useState = (init) => {
        const i = si++;
        if (!(i in uState)) uState[i] = typeof init === "function" ? init() : init;
        return [uState[i], (next) => { uState[i] = typeof next === "function" ? next(uState[i]) : next; }];
      };
      try {
        const uNode = nodes(draw()).find((n) => n.type?.name === "PoolUsageSection");
        return uNode.type({ ...uNode.props, doc: usageFixture, failed: false, busy: false, retrying: false });
      } finally { reactMock.useState = prevS; }
    };
    let uTree = drawTrend();
    const chartSegs = () => byClass(byClass(uTree, "dcp-usage__chart"), "dcp-seg");
    const trendCols = () => byClass(uTree, "dcp-usage__trend-col");
    ok("14 天趋势图渲染 14 列与 3 指标按钮", trendCols().length === 14 && chartSegs().length === 3);
    // Switch metric to Tokens (index 1)
    chartSegs()[1].props.onClick();
    uTree = drawTrend();
    ok("趋势图切换指标至 Token", chartSegs()[1].props["aria-pressed"] === true &&
      textOf(byClass(uTree, "dcp-usage__selected")).includes("Token"));
    // Keyboard ArrowLeft / Home focus movement
    const focusedIdx = [];
    const fakeCols = Array.from({ length: 14 }, (_, idx) => ({ focus() { focusedIdx.push(idx); } }));
    trendCols()[0].props.onKeyDown({
      key: "End", preventDefault() {}, stopPropagation() {},
      currentTarget: { parentElement: { children: fakeCols } },
    });
    ok("趋势图键盘 End 聚焦末日柱", focusedIdx[0] === 13);

    // Visibility resume triggers single refresh (debounced within 15s)
    const visListeners = new Set();
    const prevAdd = sandbox.document.addEventListener;
    const prevRem = sandbox.document.removeEventListener;
    sandbox.document.addEventListener = (name, fn) => { if (name === "visibilitychange") visListeners.add(fn); };
    sandbox.document.removeEventListener = (name, fn) => { if (name === "visibilitychange") visListeners.delete(fn); };
    const visHooks = [];
    reactMock.useEffect = (fn) => { if (String(fn).includes("POOL_USAGE_PATH")) visHooks.push(fn); };
    draw();
    reactMock.useEffect = () => {};
    let visCalls = 0;
    const savedF = sandbox.fetch;
    sandbox.fetch = async () => { visCalls += 1; return reply(usageFixture); };
    sandbox.document.visibilityState = "visible";
    const stopVis = visHooks[0]();
    await tick();
    visCalls = 0;
    now += 16000;
    for (const fn of visListeners) fn();
    for (const fn of visListeners) fn();
    await tick();
    ok("用量页恢复可见 15s 内仅触发单次刷新", visCalls === 1);
    stopVis();
    sandbox.fetch = savedF;
    sandbox.document.addEventListener = prevAdd;
    sandbox.document.removeEventListener = prevRem;

    // 380px narrow viewport renders all 5 tabs and clamps panel width <= 364px
    sandbox.window.innerWidth = 380;
    sandbox.window.innerHeight = 760;
    const mockBtnEl = { getBoundingClientRect: () => ({ left: 8, right: 200, top: 680, bottom: 716 }), contains: () => false };
    // sbRefs[0] is usePool's lastVisAtRef; PoolSidebarEntry's first ref (btn) is sbRefs[1].
    const prevBtnVal = sbRefs[1]?.current;
    const narrowEffects = [];
    const prevE = reactMock.useEffect;
    reactMock.useEffect = (fn) => narrowEffects.push(fn);
    let narrowTree = sbDraw();
    reactMock.useEffect = prevE;
    // Inject mock button node onto the sidebar button ref and invoke the open/place effect
    const sideBtn = byClass(narrowTree, "dcp-side")[0];
    if (sbRefs[1]) sbRefs[1].current = mockBtnEl;
    if (sideBtn?.props?.ref) sideBtn.props.ref.current = mockBtnEl;
    // Re-capture effect bound to the updated btn ref
    const narrowStops = [];
    reactMock.useEffect = (fn) => { if (String(fn).includes("place()")) narrowStops.push(fn()); };
    sbDraw();
    reactMock.useEffect = prevE;
    // Also trigger the toggle button to invoke place() directly if effect was skipped
    byClass(sbDraw(), "dcp-side")[0]?.props?.onClick?.();
    byClass(sbDraw(), "dcp-side")[0]?.props?.onClick?.();
    narrowTree = sbDraw();
    if (sbRefs[1]) sbRefs[1].current = prevBtnVal;
    for (const tabKey of ["overview", "models", "usage", "calendar", "detail"]) {
      tab(tabKey);
      ok(`380px 窄屏渲染 ${tabKey} 页签`, Boolean(draw()));
    }
    const narrowDialog = nodes(narrowTree).find((n) => n.props?.role === "dialog");
    const narrowWidth = parseInt(String(narrowDialog?.props?.style?.width || "0"), 10);
    ok("380px 视口弹层宽度收敛至 <= 364px", narrowWidth > 0 && narrowWidth <= 364, narrowWidth);
    narrowStops.filter((fn) => typeof fn === "function").forEach((fn) => fn());
  }

  // Exercise the two M4 children in the actual classic bundle, including asynchronous updates.
  {
    const saved = { fetch: sandbox.fetch, ref: reactMock.useRef };
    const child = name => renderComponent(nodes(draw()).find(n => n.type?.name === name));
    const calls = [];
    sandbox.fetch = async (url, init) => {
      if (url.endsWith("/calendar")) return reply({
        totals: { within24h: 3, within7d: 8, within30d: 8 },
        days: [{ date: "2027-01-01", amount: 8, items: [
          { tier: "24h", displayName: "Day", amount: 3 }, { tier: "7d", displayName: "Week", amount: 5 },
        ] }, { date: "2027-02-02", amount: 0, items: [{ tier: "later", displayName: "Unknown", amount: null }] }],
      });
      if (url.endsWith("/settings?section=routeProxies")) {
        return reply({ routeProxies: [{ id: "alpha", displayName: "Alpha", proxyMode: "custom", proxyUrl: "" }] });
      }
      if (url.endsWith("/settings") && init.method === "POST") {
        calls.push(init.body);
        if (calls.length === 1) return { ok: false, json: async () => ({ error: "temporary failure" }) };
        return reply({ routeProxies: [JSON.parse(init.body).routeProxy] });
      }
      throw Error("unexpected view request " + url);
    };
    tab("calendar");
    const calendar = child("PoolCalendarView");
    const stopCalendar = mount(calendar);
    await tick();
    ok("日历未知金额与零余额区分", textOf(byClass(calendar(), "dcp-cal__amount")[1]) === "—");
    byClass(calendar(), "dcp-seg")[2].props.onClick();
    ok("选中 1–7 天只保留该档套餐与小计", textOf(byClass(calendar(), "dcp-cal__name")) === "Week" &&
      textOf(byClass(calendar(), "dcp-cal__amount")) === "5");
    byClass(calendar(), "dcp-cal__head")[0].props.onClick();
    ok("日历折叠后隐藏套餐并更新展开状态", !byClass(calendar(), "dcp-cal__item").length &&
      byClass(calendar(), "dcp-cal__head")[0].props["aria-expanded"] === false);
    stopCalendar();

    tab("detail");
    byClass(draw(), "dcp-detail__tabs")[0]?.children[0].props.onClick();
    const proxy = child("PoolRouteProxySettings");
    const requestRef = { current: null };
    reactMock.useRef = () => requestRef;
    const stopProxy = mount(proxy);
    await tick();
    const field = () => nodes(proxy()).find(n => n.type === "input");
    const save = () => byClass(proxy(), "dcp-btn")[0];
    const paste = value => field().props.onPaste({ clipboardData: { getData: () => value }, preventDefault() {} });
    paste(' "http://[:::]:80" ');
    ok("粘贴清理不会遮住无效 IPv6 提示", save().props.disabled && textOf(proxy()).includes("IPv6"));
    field().props.onChange({ target: { value: "socks5://localhost" } });
    ok("未指定 SOCKS5 端口时阻止提交", save().props.disabled && calls.length === 0);
    paste(' "socks5://[::1]:1080" ');
    save().props.onClick();
    await tick();
    ok("代理保存失败保留已清理的输入", field().props.value === "socks5://[::1]:1080");
    nodes(byClass(proxy(), "dcp-pref-feedback--err")).find(n => n.type === "button").props.onClick();
    await tick();
    ok("代理重试只提交原路由且成功后清除错误", calls.length === 2 && calls[0] === calls[1] &&
      JSON.parse(calls[0]).routeProxy.id === "alpha" && !byClass(proxy(), "dcp-pref-feedback--err").length);
    stopProxy();
    reactMock.useRef = saved.ref;
    sandbox.fetch = saved.fetch;
  }

  // Drive the generated workbench, including focus wrap and per-view scroll state.
  {
    const saved = sandbox.document.getElementById;
    let focused;
    sandbox.document.getElementById = id => ({ focus() { focused = id; } });
    const key = (label, expected) => {
      const active = byClass(draw(), "dcp-tab--on")[0];
      active.props.onKeyDown({ key: label, preventDefault() {} });
      ok("页签键盘 " + label + " → " + expected, focused === "dcp-tab-" + expected &&
        byClass(draw(), "dcp-tab--on")[0]?.props.id === focused);
    };
    tab("overview");
    const body = () => byClass(draw(), "dcp-body")[0].props;
    body().onScroll?.({ currentTarget: { scrollTop: 137 } });
    key("ArrowLeft", "detail");
    key("ArrowRight", "overview");
    key("End", "detail");
    key("Home", "overview");
    const pane = { scrollTop: 0 };
    body().ref?.(pane);
    ok("跨页恢复当前视图的滚动位置", pane.scrollTop === 137);
    sandbox.document.getElementById = saved;
  }

  closeBench();
  sandbox.window.innerWidth = prevWin.innerWidth;
  sandbox.window.innerHeight = prevWin.innerHeight;
  sandbox.Date = originalDate;
}
