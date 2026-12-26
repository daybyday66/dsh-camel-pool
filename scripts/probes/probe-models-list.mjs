import { prepareProbe } from "./probe-config.mjs";
const probeConfig = prepareProbe({"key": true, "proxy": true});

import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module";
const ROOT=probeConfig.root;
const require=createRequire(path.join(ROOT,"package.json"));
const undici=require("undici");
const key=fs.readFileSync(probeConfig.file,"utf8").trim();
const pa=new undici.ProxyAgent(probeConfig.proxyUrl);
const r=await undici.fetch("https://generativelanguage.googleapis.com/v1beta/openai/models",{dispatcher:pa,headers:{authorization:"Bearer "+key,"x-goog-api-key":key},signal:AbortSignal.timeout(20000)});
const j=await r.json();
const ids=(j.data||[]).map(m=>m.id);
console.log("count",ids.length);
console.log(ids.join("\n"));
