import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createTransferCommand } from "./transfer.js";
import { globFilename } from "./glob.js";

async function run(url: string, output: string, maxBufferBytes = 256, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  let requests = 0, opens = 0, stdout = "", stderr = "";
  const open = fs.open.bind(fs);
  fs.open = (...args) => { opens++; return open(...args); };
  const command = createTransferCommand({ authorize: () => true, limits: { maxBufferBytes, maxUrls: 4 },
    transport: async () => {
      requests++;
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
    },
  }, {
    name: "curl", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      createDirs: true, urls: [url], outputs: [{ output, remoteName: false }], data: [], headers: [],
      include: false, head: false, get: false, location: false, remoteName: false,
      fail: false, failWithBody: false, silent: false, showError: false,
      verbose: false, globoff: false, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
    }),
  });
  const result = await command.execute({ command: "curl", args: [url, "-o", output], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, fs, requests, opens, stdout, stderr };
}

const url = `https://example.test/{${"a".repeat(32)}}`;
const boundary = `/${"#1".repeat(7)}${"b".repeat(31)}`;
for (const [name, input, output] of [
  ["repeated capture", url, "#1".repeat(32)],
  ["one byte over", url, `${boundary}x`],
  ["multibyte capture", `https://example.test/{${"é".repeat(16)}}`, "#1".repeat(9)],
  ["multiple captures", "https://example.test/{abcdefgh}/{ijklmnop}", "#1#2".repeat(17)],
]) test(`filename admission rejects ${name} before dispatch or file opening`, async () => {
  const result = await run(input!, output!);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.ok(result.stderr.includes("Output filename exceeds host buffer limit"), result.stderr);
  assert.equal(result.requests, 0);
  assert.equal(result.opens, 0);
  assert.equal(result.stdout, "");
});

for (const [name, input, output, filename, limit] of [
  ["exact boundary", url, boundary, `/${"a".repeat(224)}${"b".repeat(31)}`, 256],
  ["UTF-8 exact boundary", "https://example.test/{😀}", `/${"#1".repeat(63)}abc`, `/${"😀".repeat(63)}abc`, 256],
  ["literal and unresolved references", "https://example.test/{a}", "out-#1-#2-#0-#", "/out-a-#2-#0-#", 256],
  ["multiple UTF-8 captures", "https://example.test/{é}/{😀}", "#2-#1-#2", "/😀-é-😀", 256],
  ["stdout routing", "https://example.test/{-}", "#1", "-", 256],
  ["unlimited default", url, `${"#1/".repeat(9)}file`, `/${`${"a".repeat(32)}/`.repeat(9)}file`, Infinity],
] as const) test(`filename admission preserves ${name}`, async () => {
  const result = await run(input, output, limit);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests, 1);
  assert.equal(result.stderr, "");
  if (filename === "-") assert.equal(result.stdout, "ok");
  else assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, filename)), "ok");
});

test("long substitution honors the caller checkpoint before dispatch", async () => {
  const controller = new AbortController();
  const reason = new Error("caller stopped filename expansion");
  registerYieldCheckpoint(controller.signal, () => { controller.abort(reason); });
  await assert.rejects(run(url, "#1".repeat(8192), Infinity, controller.signal), error => error === reason);
});

for (const [template, captures] of [
  ["#1", ["😀".repeat(8192)]],
  ["x".repeat(8192), []],
  [`#${"0".repeat(8192)}1`, ["x"]],
] as const) test(`filename scanning yields during ${captures.length ? template.length > 2 ? "capture numbers" : "capture sizing" : "literal text"}`, async () => {
  const controller = new AbortController();
  const reason = new Error("checkpoint cancellation");
  registerYieldCheckpoint(controller.signal, () => { controller.abort(reason); });
  await assert.rejects(async () => globFilename(template, captures, Infinity, controller.signal), error => error === reason);
});

test("repeated references count capture bytes once without encoding the output", async t => {
  const signal = new AbortController().signal;
  let checkpoints = 0;
  registerYieldCheckpoint(signal, () => { checkpoints++; });
  t.mock.method(TextEncoder.prototype, "encode", () => assert.fail("filename admission must not encode strings"));
  const capture = "😀".repeat(4096);
  assert.equal(await globFilename("#1".repeat(64), [capture], 4096 * 4 * 64, signal), capture.repeat(64));
  assert.ok(checkpoints > 0 && checkpoints < 4, `capture sizing was repeated: ${checkpoints} checkpoints`);
});
