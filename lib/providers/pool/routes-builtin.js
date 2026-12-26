// v1 exports used by the host, panel and existing scripts.
import { createDriverRoute } from "../../drivers/registry.js";
export { couponLocalMs, isoToLocalText, createBailianKeyReader, createBailianCreditsReader } from "../../drivers/bailian.js";
export { createQiniuKeyReader } from "../../drivers/qiniu.js";

export function bailianRoute(readKey, readVoucher) {
  return createDriverRoute("bailian", readKey, readVoucher);
}

export function qiniuRoute(readKey) {
  return createDriverRoute("qiniu", readKey);
}
