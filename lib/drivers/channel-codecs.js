import {
  CHANNEL_KINDS,
  CHANNEL_REGIONS,
  channelIdMatches,
  normalizeCustomApiPath,
  normalizeCustomBaseUrl,
  normalizeCustomKeyHint,
  normalizeCustomModels,
} from "../channel-registry.js";

import { migrateRouteProxy } from "../state/migrations.js";

export function parseRouteProxy(body) {
  try { return { ok: true, fields: migrateRouteProxy(body) }; }
  catch (error) { return { ok: false, status: 400, error: error.message }; }
}

const jsonObjectCredential = (requireAccessToken) => (secret) => {
  let parsed;
  try {
    parsed = JSON.parse(secret);
  } catch {
    return { ok: false, status: 400, error: "bad-json", message: "该渠道要粘贴 JSON（导出脚本产出的那一份）" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "bad-json", message: "顶层应是 JSON 对象" };
  }
  if (requireAccessToken) {
    const token = parsed?.auth?.accessToken ?? parsed?.accessToken;
    if (typeof token !== "string" || token === "") {
      return {
        ok: false,
        status: 400,
        error: "no-access-token",
        message: "快照里找不到非空的 auth.accessToken，插件会判为未登录",
      };
    }
  }
  return { ok: true, content: JSON.stringify(parsed, null, 2) + "\n" };
};

const BUILTIN_CODECS = {
  workbuddy: {
    invalidId: {
      error: "bad-workbuddy-id",
      message: "workbuddy 渠道的 id 须形如 workbuddy<N>（N≥1），如 workbuddy4",
    },
    parseCreate(body) {
      const rawRegion = typeof body?.region === "string" ? body.region.trim() : "";
      const region = CHANNEL_REGIONS.includes(rawRegion) ? rawRegion : undefined;
      const followDesktop = region === "global" ? body?.followDesktop === true : undefined;
      return {
        ok: true,
        fields: {
          ...region === undefined ? {} : { region },
          ...followDesktop === undefined ? {} : { followDesktop },
        },
      };
    },
    encodeCredential: jsonObjectCredential(true),
  },
  trae: {
    invalidId: {
      error: "bad-trae-id",
      message: "trae 渠道的 id 须形如 trae / trae2 / trae3",
    },
    parseCreate: () => ({ ok: true, fields: {} }),
    encodeCredential: jsonObjectCredential(false),
  },
  qoder: {
    invalidId: {
      error: "bad-qoder-id",
      message: "qoder 渠道的 id 须形如 qoder1 / qoder2 / qoder3",
    },
    parseCreate: () => ({ ok: true, fields: {} }),
    encodeCredential(secret) {
      if (!secret.trim().startsWith("pt-")) {
        return { ok: false, status: 400, error: "not-a-pat", message: "Qoder 的凭据应是 pt- 开头的官方 PAT" };
      }
      return { ok: true, content: secret.replace(/[\r\n]+/g, "").trim() + "\n" };
    },
  },
  custom: {
    invalidId: {
      error: "bad-id",
      message: "custom 渠道的 id 形状不合法",
    },
    parseCreate(body) {
      const baseUrl = normalizeCustomBaseUrl(body?.baseUrl);
      if (baseUrl === undefined) {
        return {
          ok: false,
          status: 400,
          error: "bad-base-url",
          message: "自定义路由必须填上游地址，且须以 http:// 或 https:// 开头（如 https://api.example.com/v1）",
        };
      }
      const models = normalizeCustomModels(body?.models);
      if (models.length === 0) {
        return {
          ok: false,
          status: 400,
          error: "empty-models",
          message: "至少填一个模型 id（上游 /models 或文档里那些名字，逗号或换行分隔）",
        };
      }
      const proxy = parseRouteProxy(body);
      if (!proxy.ok) return proxy;
      const apiKeyHint = normalizeCustomKeyHint(body?.apiKeyHint);
      return {
        ok: true,
        fields: {
          baseUrl,
          ...(body?.proxyMode === undefined ? {} : proxy.fields),
          apiPath: normalizeCustomApiPath(body?.apiPath),
          models,
          ...body?.authless === true ? { authless: true } : {},
          ...apiKeyHint === undefined ? {} : { apiKeyHint },
        },
      };
    },
    encodeCredential(secret) {
      const cleaned = secret.replace(/[\r\n]+/g, "").trim();
      if (cleaned === "") {
        return { ok: false, status: 400, error: "empty-secret", message: "密钥不能为空" };
      }
      return { ok: true, content: cleaned + "\n" };
    },
  },
  lingxi: {
    parseCreate: () => ({ ok: true, fields: {} }),
    encodeCredential(secret) {
      const text = String(secret ?? "").trim();
      if (text === "") {
        return { ok: false, status: 400, error: "bad-wps-sid", message: "WPS 灵犀的凭据应为有效的 wps_sid" };
      }
      const hasPrefix = /(?:^|[\s;,])wps_sid=/u.test(text);
      const match = hasPrefix ? text.match(/(?:^|[\s;,])wps_sid=["']?([^\s;,"'}]+)["']?/u) : null;
      if (!hasPrefix && text.includes("=")) {
        return { ok: false, status: 400, error: "bad-wps-sid", message: "WPS 灵犀的凭据应为有效的 wps_sid" };
      }
      const value = hasPrefix
        ? String(match ? match[1] : "").trim()
        : String(text.split(/[\s;,"']+/u)[0] ?? "").trim();
      if (value === "" || /[\x00-\x1f\x7f\r\n]/u.test(value)) {
        return { ok: false, status: 400, error: "bad-wps-sid", message: "WPS 灵犀的凭据应为有效的 wps_sid" };
      }
      return { ok: true, content: value + "\n" };
    },
  },
};

const codecRegistry = new Map(Object.entries(BUILTIN_CODECS));

/** 注册或覆盖渠道的管理校验与凭据编码器；返回注销函数。 */
export function registerChannelAdminCodec(kind, codec) {
  if (typeof kind !== "string" || kind.trim() === "" || !codec || typeof codec !== "object") {
    throw new TypeError("channel admin codec requires kind and object");
  }
  const key = kind.trim();
  const prev = codecRegistry.get(key);
  codecRegistry.set(key, codec);
  return () => {
    if (codecRegistry.get(key) !== codec) return false;
    if (prev !== undefined) codecRegistry.set(key, prev);
    else codecRegistry.delete(key);
    return true;
  };
}

export function channelAdminCodec(kind) {
  return codecRegistry.get(kind);
}

/** 校验创建槽位请求并抽取各驱动专属字段。 */
export function validateChannelCreate(kind, id, body) {
  if (!Object.hasOwn(CHANNEL_KINDS, kind)) {
    return {
      ok: false,
      status: 400,
      error: "unknown-kind",
      message: `kind 只能是 ${Object.keys(CHANNEL_KINDS).join(" / ")}`,
    };
  }
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) {
    return {
      ok: false,
      status: 400,
      error: "bad-id",
      message: "id 须为小写字母开头，仅含小写字母/数字/连字符，≤32 位",
    };
  }
  const codec = channelAdminCodec(kind);
  if (!channelIdMatches(kind, id)) {
    const spec = CHANNEL_KINDS[kind];
    if (spec.multi !== true) {
      return {
        ok: false,
        status: 400,
        error: "singleton-id",
        message: `${kind} 是单例渠道，id 必须是 "${kind}"`,
      };
    }
    if (codec?.invalidId) {
      return { ok: false, status: 400, ...codec.invalidId };
    }
    return { ok: false, status: 400, error: "bad-id", message: `${kind} 渠道的 id 形状不合法` };
  }
  if (typeof codec?.parseCreate === "function") {
    return codec.parseCreate(body);
  }
  return { ok: true, fields: {} };
}

/** 按驱动编码并校验待落盘凭据。 */
export function encodeChannelCredential(kind, secret) {
  if (typeof secret !== "string" || secret.trim() === "") {
    return { ok: false, status: 400, error: "empty-secret" };
  }
  const codec = channelAdminCodec(kind);
  if (typeof codec?.encodeCredential === "function") {
    return codec.encodeCredential(secret);
  }
  return {
    ok: false,
    status: 400,
    error: "unsupported-credential",
    message: `${kind} 渠道不支持通过此接口写入凭据`,
  };
}
