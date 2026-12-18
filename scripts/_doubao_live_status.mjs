/** 只读探测豆包工作实时状态：登录态 / 额度 / 签到状态。不执行签到，不打凭据。 */
import { installHostDepsStub } from "./_hostdeps-stub.mjs";
installHostDepsStub();
const doubao = await import("../lib/providers/doubao/index.js");
const opt = { autoLaunch: false, force: process.argv.includes("--force"), logger: console };
const brief = (o) => {
  if (!o || typeof o !== "object") return o;
  const out = {};
  for (const k of ["status", "signedIn", "reason", "remain", "total", "endTime", "creditsError", "supported", "claimable", "checkedIn", "claimedToday", "reward", "continuousDays", "totalDays", "lastDate", "message"]) {
    if (o[k] !== undefined) out[k] = o[k];
  }
  if (Array.isArray(o.accounts)) out.accounts = o.accounts.map((a) => ({ name: a.name, remain: a.remain, total: a.total }));
  if (o.credits) out.credits = brief(o.credits);
  return out;
};
try { console.log("[status]", JSON.stringify(brief(await doubao.doubaoStatus(opt)))); } catch (e) { console.log("[status] err:", String(e).slice(0, 200)); }
try { console.log("[credits]", JSON.stringify(brief(await doubao.doubaoCredits(opt)))); } catch (e) { console.log("[credits] err:", String(e).slice(0, 200)); }
try { console.log("[checkin]", JSON.stringify(brief(await doubao.doubaoCheckinStatus(opt)))); } catch (e) { console.log("[checkin] err:", String(e).slice(0, 200)); }
