import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { defaultNetworkLimits } from "safe-bash-network-engine/types";
import { createCurlCommand } from "./curl.js";
import { parseCurlInput } from "./input.js";

function context(value: string, expansion: string, tail: string[] = []): CommandContext {
  return {
    command: "curl", args: ["--variable", `v=${value}`, "--expand-data", expansion, ...tail, "https://example.test/a"],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
}

for (const [transform, value, expected] of [
  ["json", "a".repeat(32), "a".repeat(32)],
  ["url", "a".repeat(48), "a".repeat(48)],
  ["json", '\u0000\b\t\n\f\r\u001f"\\/é中😀', '\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\/é中😀'],
  ["url", "AZaz09-._~ /é中😀", "AZaz09-._~%20%2F%C3%A9%E4%B8%AD%F0%9F%98%80"],
  ["json:url", '"é"', "%5C%22%C3%A9%5C%22"],
  ["", "\uFEFFx", "\uFEFFx"],
  ["", "x\uFEFFy", "x\uFEFFy"],
  ["json", "\uFEFFx", "\uFEFFx"],
  ["json", "x\uFEFFy", "x\uFEFFy"],
  ["b64", "\uFEFFx", "77u/eA=="],
  ["b64", "x\uFEFFy", "eO+7v3k="],
  ["json:b64", "\uFEFFx", "77u/eA=="],
  ["json:b64", "x\uFEFFy", "eO+7v3k="],
] as const) test(`curl ${transform || "plain expansion"} uses actual transformed bytes within a 128-byte cap (${value.length} characters)`, async () => {
  const bodies: Uint8Array[] = [];
  let stderr = "";
  const command = createCurlCommand({ limits: { maxBufferBytes: 128 }, authorize: () => true,
    transport: async request => {
      bodies.push(await collectBytes(request.body!, { maxBytes: 128 }));
      return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), async dispose() {} };
    },
  });
  const result = await command.execute({ ...context(value, transform ? `{{v:${transform}}}` : "{{v}}"),
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(bodies, [new TextEncoder().encode(expected)]);
});

test("curl counts the leading BOM in expansion and aggregate argument byte limits", async () => {
  const input = context("\uFEFFx", "{{v}}{{v}}");
  await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes: 7 }),
    { exitCode: 2, message: "Variable expansion exceeds host buffer limit" });
  const total = Buffer.byteLength("--data\uFEFFx\uFEFFxhttps://example.test/a");
  await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes: total - 1 }),
    { exitCode: 2, message: "Expanded arguments exceed host buffer limit" });
  await parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes: total });
});

for (const [transform, value, length] of [
  ["json", "\u0001".repeat(21) + '"', 128],
  ["url", " ".repeat(42) + "aa", 128],
] as const) test(`curl ${transform} rejects oversized output before encoding it`, async t => {
  const stringify = t.mock.method(JSON, "stringify");
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const input = context(value, `{{v:${transform}}}`);
  await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes: length - 1 }),
    { exitCode: 2, message: "Variable transformation exceeds host buffer limit" });
  assert.ok(!stringify.mock.calls.some(call => call.arguments[0] === value));
  assert.ok(!encode.mock.calls.some(call => Buffer.byteLength(call.arguments[0] ?? "") > length - 1));

  // The exact transform cap admits the value; only the argument overhead fails.
  await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes: length }),
    { exitCode: 2, message: "Expanded arguments exceed host buffer limit" });
});

for (const transform of ["json", "url"]) test(`curl ${transform} retains aggregate expanded-argument limits`, async () => {
  const value = "a".repeat(48);
  const input = context(value, `{{v:${transform}}}`, ["--expand-data", `{{v:${transform}}}`]);
  const total = Buffer.byteLength("--data" + value + "--data" + value + "https://example.test/a");
  await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes: total - 1 }),
    { exitCode: 2, message: "Expanded arguments exceed host buffer limit" });
  await parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes: total });
});
