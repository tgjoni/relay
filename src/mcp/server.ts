// Minimal MCP stdio server: forwards tool calls to the running Relay app over its local bridge.
import * as http from "node:http";
import * as readline from "node:readline";

const PORT = Number(process.env.RELAY_PORT);
const TOKEN = process.env.RELAY_TOKEN || "";
const TASK = process.env.RELAY_TASK || "";
const KEY = process.env.RELAY_KEY || "";
const TOOLS: any[] = JSON.parse(process.env.RELAY_TOOLS || "[]");

function call(name: string, args: any): Promise<any> {
  return new Promise((resolve) => {
    const body = JSON.stringify({ token: TOKEN, taskId: TASK, key: KEY, name, args });
    const req = http.request({ host: "127.0.0.1", port: PORT, path: "/tool", method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve({ content: [{ type: "text", text: "Relay did not answer." }], isError: true });
        }
      });
    });
    req.on("error", (e) => resolve({ content: [{ type: "text", text: `Relay is not reachable: ${e.message}` }], isError: true }));
    req.end(body);
  });
}
const out = (msg: any) => process.stdout.write(JSON.stringify(msg) + "\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (method === "initialize") return out({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "relay", version: "0.1.0" } } });
  if (method === "notifications/initialized") return;
  if (method === "ping") return out({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return out({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") {
    const r = await call(params?.name, params?.arguments || {});
    return out({ jsonrpc: "2.0", id, result: r });
  }
  if (id != null) out({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${method}` } });
});
