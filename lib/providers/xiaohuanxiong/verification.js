import { randomBytes } from "node:crypto";
import { loopbackRequest } from "../../shared/http.js";

// 独立文档，双重 sandbox。不得把第三方 SDK 加载到宿主主页面。
export function serveVerification(req, res) {
  if (!loopbackRequest(req) || (req.headers?.["sec-fetch-dest"] && req.headers["sec-fetch-dest"] !== "iframe")) {
    res.writeHead(403);
    return res.end();
  }
  if (req.method !== "GET") { res.writeHead(405); return res.end(); }
  const nonce = randomBytes(18).toString("base64");
  const cdn = "https://*.alicdn.com https://*.aliyuncs.com https://*.aliyun.com";
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; " +
      "script-src 'nonce-" + nonce + "' " + cdn + "; style-src 'unsafe-inline' " + cdn +
      "; img-src data: blob: " + cdn + "; font-src data: " + cdn + "; connect-src data: " + cdn,
  });
  res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><title>小浣熊安全验证</title>' +
    '<body style="margin:0;text-align:center;font:14px system-ui;color:#82858c">' +
    '<p id="hint" role="status">正在加载安全验证…</p><div id="captcha"></div>' +
    '<button id="trigger" hidden style="font:inherit;color:white;background:#3367d6;border:0;border-radius:8px;padding:9px 20px;cursor:pointer">继续验证</button>' +
    '<script nonce="' + nonce + '">(' + raccoonWidget.toString() + ')()</script></body></html>');
}

// 这里运行在隔离的验证页，仅与发起签到的父窗口交换验证参数和确认状态。
function raccoonWidget() {
  const send = (event, param) => parent.postMessage({ type: 'camel-raccoon', event, param }, '*');
  const fail = () => send('error');
  const hint = document.getElementById('hint');
  const trigger = document.getElementById('trigger');
  let confirming = false;
  trigger.addEventListener('click', () => { hint.textContent = '请按提示完成安全验证'; });
  window.AliyunCaptchaConfig = { region: 'cn', prefix: 'hk1r5l' };
  const sdk = document.createElement('script');
  sdk.src = 'https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js';
  sdk.onerror = fail;
  sdk.onload = async () => {
    try {
      await window.initAliyunCaptcha({
        SceneId: '1pkmy0x3', mode: 'popup', language: 'cn',
        element: '#captcha', button: '#trigger', slideStyle: { width: 320, height: 40 },
        rem: Math.min(1, (window.innerWidth - 24) / 320),
        getInstance(instance) {
          send('ready');
          hint.textContent = '正在请求安全验证…';
          // 无痕验证首次可能要求用户直接操作 SDK 绑定的按钮，不模拟点击。
          setTimeout(() => {
            if (confirming) return;
            trigger.hidden = false;
            hint.textContent = '若未弹出验证，请点击下方按钮';
          }, 1800);
          setTimeout(() => {
            if (!confirming) {
              try { instance?.show?.(); } catch { /* 保留 SDK 原生按钮 */ }
            }
          }, 200);
        },
        onError: fail,
        onClose: reason => { if (!confirming && reason === 'userDismiss') fail(); },
        captchaVerifyCallback(param) {
          confirming = true;
          trigger.hidden = true;
          hint.textContent = '正在确认领取结果…';
          return new Promise(resolve => {
            const receive = e => {
              if (e.source !== parent || e.data?.type !== 'camel-result') return;
              window.removeEventListener('message', receive);
              resolve({ captchaResult: e.data.ok === true, bizResult: e.data.ok === true });
            };
            window.addEventListener('message', receive);
            send('verify', param);
          });
        },
      });
    } catch { fail(); }
  };
  document.head.appendChild(sdk);
}
