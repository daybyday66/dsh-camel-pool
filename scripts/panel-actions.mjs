// 驱动真实面板按钮和挂载回调。剪贴板、时钟、接口均在客户端 VM 内模拟。
export async function checkPanelActions({ sandbox, reactMock, render, renderSidebar, nodes, textOf, byClass, ok }) {
  const doc = {
    provider: "dsh-pool", patch: "ux-v72", credits: { total: 125, accounts: [] },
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
  const usage = nodes(draw()).find(n => n.type?.name === "PoolUsageSection");
  const renderUsage = doc => usage.type({ ...usage.props, doc });
  ok("用量缺少当天窗口时局部重试", textOf(renderUsage({ windows: {} })).includes("用量读取失败"));
  ok("部分坏行不妨碍有效用量展示", byClass(renderUsage({ windows: { day: {
    platforms: [null, { name: "alpha", requests: 2, models: [null] }], tokens: { total: 480 }
  } }, trend: [null] }), "dcp-usage__stat").length > 0);
  tab("overview");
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
  sandbox.Date = originalDate;
}
