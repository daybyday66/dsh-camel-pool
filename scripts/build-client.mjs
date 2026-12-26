#!/usr/bin/env node
/**
 * build-client.mjs —— 从 src/client/ 模块化源码确定性合成 lib/client.js。
 *
 * 用法：
 *   node scripts/build-client.mjs          生成并校验 lib/client.js（原子写，LF）
 *   node scripts/build-client.mjs --check  仅校验磁盘上的 lib/client.js 是否与 src/client/ 一致
 *
 * 契约：
 *   1. 输出必须是 classic-script 形态（window.__ModuleLoader__.load），禁止任何顶层 import/export；
 *   2. 输出必须通过 node:vm `new vm.Script(...)` 语法解析。
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(ROOT, "src", "client");
const OUT_FILE = path.join(ROOT, "lib", "client.js");

const PART_FILES = [
  "shared/error-boundary.js",
  "shared/net-error.js",
  "contributions/workbuddy.js",
  "contributions/trae.js",
  "contributions/qoder.js",
  "contributions/panel.js",
  "styles/pool-credits.js",
  "pool/overview-view.js",
  "pool/route-search.js",
  "pool/credits-view.js",
  "pool/checkin-view.js",
  "pool/settings-view.js",
  "pool/usage-view.js",
  "pool/calendar-view.js",
  "pool/proxy-view.js",
  "contributions/pool-credits.js",
  "contributions/codearts.js",
  "styles/polish.js",
  "entry.js",
];

const HEADER = [
  "/**",
  " * dsh-camel-pool —— 浏览器侧（由 scripts/build-client.mjs 从 src/client/ 合成，请勿直接手改本文件）。",
  " *",
  " * 为什么需要合成而不是拆成运行时 ESM：",
  " *   DSH 的客户端模块系统「一个包 = 一个客户端入口」（`exports[\"./client\"]`，行 id = 包名），",
  " *   宿主把它原样拼进 combo bundle 用 classic <script> 执行；一旦出现顶层 import/export，",
  " *   整批客户端代码都会抛 SyntaxError。因此源码按职责拆分在 src/client/，构建时合成为",
  " *   单个 classic-script 模块，各贡献靠独立 IIFE 作用域隔离。",
  " */",
  "",
  "window.__ModuleLoader__.load({",
  "\t// 行 id 必须等于 npm 包名（dsh-client-modules 的 clientExportOf 契约）",
  "\tid: \"dsh-camel-pool\",",
  "\tfactory: (require) => {",
  "\t\tvar module = { exports: {} };",
  "\t\tvar exports = module.exports;",
  "\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: \"Module\" });",
  "",
  "\t\tconst react = require(\"react\");",
  "",
].join("\n");

const FOOTER = [
  "",
  "\t\treturn module.exports;",
  "\t},",
  "});",
  "",
].join("\n");

function normalizeLf(text) {
  return text.replace(/\r\n/g, "\n");
}

function assembleClient() {
  const chunks = [HEADER];
  for (const rel of PART_FILES) {
    const full = path.join(SRC_DIR, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`缺少客户端源码分片：src/client/${rel}`);
    }
    const content = normalizeLf(fs.readFileSync(full, "utf8")).replace(/\n+$/, "");
    chunks.push(content);
    chunks.push("");
  }
  const assembled = chunks.join("\n") + FOOTER;

  const topLevelImportExport = [];
  assembled.split("\n").forEach((line, idx) => {
    if (/^\s*(?:import|export)\b/u.test(line)) {
      topLevelImportExport.push(`${idx + 1}: ${line.trim().slice(0, 80)}`);
    }
  });
  if (topLevelImportExport.length > 0) {
    throw new Error(`合成产物含非法顶层 import/export：\n${topLevelImportExport.join("\n")}`);
  }

  new vm.Script(assembled, { filename: "lib/client.js" });
  return assembled;
}

const checkOnly = process.argv.includes("--check");
const built = assembleClient();

if (checkOnly) {
  if (!fs.existsSync(OUT_FILE)) {
    console.error("[build-client] FAIL: lib/client.js 不存在，请先运行 npm run build:client");
    process.exit(1);
  }
  const current = normalizeLf(fs.readFileSync(OUT_FILE, "utf8"));
  if (current !== built) {
    console.error("[build-client] FAIL: lib/client.js 与 src/client/ 不同步，请运行 npm run build:client");
    process.exit(1);
  }
  console.log(`[build-client] ok: lib/client.js 与 src/client/ (${PART_FILES.length} 个分片) 完全一致`);
  process.exit(0);
}

const tmp = `${OUT_FILE}.${process.pid}.${Date.now().toString(36)}.tmp`;
fs.writeFileSync(tmp, built, "utf8");
fs.renameSync(tmp, OUT_FILE);
console.log(`[build-client] built lib/client.js from ${PART_FILES.length} src/client parts (${built.split("\n").length} lines)`);
