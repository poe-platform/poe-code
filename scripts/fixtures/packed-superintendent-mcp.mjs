import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const tool = {
  name: "workflow_transition",
  description: "Transition the workflow.",
  inputSchema: { type: "object", properties: { action: { type: "string", enum: ["complete"] } } }
};
const requests = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "packed-smoke", version: "1" } } },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }
];
const result = spawnSync(process.execPath, [
  "--permission", "--allow-fs-read=" + process.cwd(),
  process.argv[2], "workflow-transition", Buffer.from(JSON.stringify(tool)).toString("base64")
], {
  cwd: process.cwd(), encoding: "utf8", timeout: 10_000,
  input: requests.map(request => JSON.stringify(request)).join("\n") + "\n"
});
assert.equal(result.status, 0, result.stderr || result.error?.message);
const messages = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
assert.equal(messages.find(message => message.id === 1)?.result?.serverInfo?.name, "superintendent-workflow-transition");
assert.deepEqual(messages.find(message => message.id === 2)?.result?.tools?.map(tool => tool.name), ["workflow_transition"]);
console.log("Packed superintendent MCP binary passed");
