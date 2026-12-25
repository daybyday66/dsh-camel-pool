// 驱动真实面板按钮和挂载回调。剪贴板、时钟、接口均在客户端 VM 内模拟。
export async function checkPanelActions({ sandbox, reactMock, render, renderSidebar, nodes, textOf, byClass, ok }) {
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
  let requests = 0;
  sandbox.fetch = async url => {
    requests++;
    if (url.includes("/settings")) return { ok: false, status: 503 };
    if (url.includes("/status")) return reply({ provider: "dsh-pool", credits: null });
    return reply({ channels: [] });
  };
  reload.props.onClick();
  await tick();
  ok("设置读取失败提供单独的重试入口", byClass(draw(), "dcp-pref-feedback--err").length === 1);
  tab("overview");
  ok("刷新失败保留旧数据并解释原因", textOf(draw()).includes("保留上次结果") &&
    textOf(byClass(draw(), "dcp-total__value")) === "125" && !byClass(draw(), "dcp-skeleton").length);
  button("＋ 添加路由").props.onClick();
  await tick();
  button("第三方 API").props.onClick();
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
  const checkinBtn = button("一键签到") || button("签到中…") || button("已提交领取") || button("签到失败");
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
  closeToast();
  sandbox.Date = originalDate;
}
