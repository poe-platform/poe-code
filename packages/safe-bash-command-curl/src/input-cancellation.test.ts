import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerInternalYieldCheckpoint } from "safe-bash-contracts/yield";
import { defaultNetworkLimits } from "safe-bash-network-engine/types";
import { createCurlCommand } from "./curl.js";
import { parseCurlInput } from "./input.js";

const cases: { name: string; args: string[]; config?: string }[] = [
  ...[512, 1024, 2048].map(count => ({ name: `${count} no-I/O options`, args: Array<string>(count).fill("--silent") })),
  { name: "grouped short options", args: [`-${"s".repeat(2048)}`] },
  { name: "header file lines", args: ["--header", "@/config"], config: "# comment\n".repeat(512) },
  { name: "config comments", args: ["--config", "/config"], config: "# comment\n".repeat(512) },
  { name: "config whitespace", args: ["--config", "/config"], config: " ".repeat(4096) + "silent" },
  { name: "config quoted value", args: ["--config", "/config"], config: `data "${"\\t".repeat(2048)}"` },
  { name: "variable name scan", args: ["--variable", "v".repeat(4096) + "=value"] },
  { name: "variable expansion scan", args: ["--expand-data", "x".repeat(4096) + "{{v}}"] },
  { name: "variable expression scan", args: ["--expand-data", "{{" + "v".repeat(4096) + "}}"] },
  { name: "escaped variable delimiters", args: ["--expand-data", "\\{{".repeat(1024)] },
  ...["trim", "json", "url"].map(transform => ({ name: `variable ${transform} scan`,
    args: ["--variable", `v=${" ".repeat(4096)}`, "--expand-data", `{{v:${transform}}}`] })),
  { name: "variable transform chain", args: ["--variable", "v=x", "--expand-data", `{{v${":trim".repeat(1024)}}}`] },
];

for (const { name, args, config } of cases) test(`curl checkpoints ${name} before request or output`, async t => {
  const controller = new AbortController();
  const fs = createMemoryFuseFileSystem();
  if (config !== undefined) await writeFuseFile(fs, "/config", new TextEncoder().encode(config));
  const reason = new Error("CPU budget exhausted");
  // Shell budget exhaustion aborts its controller and throws the same reason.
  const checkpoint = t.mock.fn(() => { controller.abort(reason); throw reason; });
  registerInternalYieldCheckpoint(controller.signal, checkpoint);
  const authorize = t.mock.fn(() => true);
  const transport = t.mock.fn(async () => ({ status: 200, statusText: "OK", headers: [],
    body: toByteSource("response"), async dispose() {} }));
  const write = t.mock.fn(async () => {});
  await assert.rejects(async () => createCurlCommand({ limits: { maxBufferBytes: 32768 }, authorize, transport }).execute({
    command: "curl", args: [...args, "https://example.test/a"], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource(""), stdout: { write }, stderr: { write },
  }), error => error === reason);
  assert.equal(checkpoint.mock.callCount(), 1);
  assert.equal(authorize.mock.callCount(), 0);
  assert.equal(transport.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});

for (const cancellation of ["checkpoint", "pre-aborted", "microtask", "next turn"])
  test(`curl parser preserves the exact ${cancellation} reason`, async () => {
    const controller = new AbortController();
    const reason = new Error(cancellation);
    const input: CommandContext = {
      command: "curl", args: [...Array<string>(2048).fill("--silent"), "https://example.test/a"],
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    };
    if (cancellation === "checkpoint") registerInternalYieldCheckpoint(controller.signal, () => { throw reason; });
    if (cancellation === "pre-aborted") controller.abort(reason);
    if (cancellation === "microtask") queueMicrotask(() => controller.abort(reason));
    const pending = cancellation === "next turn" ? setImmediate(() => controller.abort(reason)) : undefined;
    try { await assert.rejects(parseCurlInput(input, defaultNetworkLimits), error => error === reason); }
    finally { clearImmediate(pending); }
  });


test("curl resumes config and variable parsing across multiple checkpoints", async t => {
  const fs = createMemoryFuseFileSystem();
  const value = 'a"'.repeat(512);
  await writeFuseFile(fs, "/config", new TextEncoder().encode(
    "# comment\n".repeat(512) + `variable v=${value}\nexpand-data "{{v:json:url}}"`,
  ));
  const signal = new AbortController().signal;
  const checkpoint = t.mock.fn(() => {});
  registerInternalYieldCheckpoint(signal, checkpoint);
  const parsed = await parseCurlInput({
    command: "curl", args: ["--config", "/config", "https://example.test/a"],
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  }, defaultNetworkLimits);
  assert.deepEqual(parsed.data, [{ kind: "data", value: "a%5C%22".repeat(512) }]);
  assert.deepEqual(parsed.urls, ["https://example.test/a"]);
  assert.ok(checkpoint.mock.callCount() > 1);
});
