import { once } from "node:events";

// Windows 可能把 listen(0) 分配到 Fetch 拒绝的端口。只在交付 URL 前重选端口，
// 此时尚未发起浏览器访问、业务查询或签到提交。
const fetchBadPorts = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

export async function listenForBrowser(server) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const ready = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await ready;
    const { port } = server.address();
    if (Number.isInteger(port) && port >= 1024 && port <= 65535 && !fetchBadPorts.has(port)) return "http://127.0.0.1:" + port;
    await new Promise(resolve => server.close(resolve));
  }
  throw new Error("No Fetch-compatible loopback port available");
}
