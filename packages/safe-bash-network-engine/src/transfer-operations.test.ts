import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";
import type { CurlArguments } from "./args.js";
import type { NetworkCommandsOptions } from "./types.js";

function operation(overrides: Partial<CurlArguments> = {}): CurlArguments {
  return { urls: ["https://example.test/"], data: [], headers: [], include: false, head: false, get: false,
    location: false, remoteName: false, fail: false, failWithBody: false, silent: false, showError: false,
    verbose: false, globoff: false, help: false, version: false, retries: 0, retryDelayMs: 0,
    maxTimeMs: Infinity, maxRedirects: Infinity, maxFileSize: Infinity, ...overrides };
}
async function run(args: CurlArguments, options: NetworkCommandsOptions) {
  let stdout = "", stderr = "";
  const command = createTransferCommand(options, { name: "curl", help: "", version: "", status: code => code, parse: () => args });
  const result = await command.execute({ command: "curl", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("host URL limit counts glob expansions across operations before requests", async () => {
  let requests = 0;
  const result = await run(operation({ urls: ["https://example.test/[1-2]"], operations: [operation()] }), {
    authorize: () => true, limits: { maxUrls: 2 }, transport: async () => { requests++; throw new Error("unexpected request"); },
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(requests, 0);
});

test("total deadline interrupts transfer rate waiting without starting another request", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0, requests = 0;
  t.mock.method(performance, "now", () => now);
  const pending = run(operation({ urls: ["https://example.test/1", "https://example.test/2"], rateIntervalMs: 1000 }), {
    authorize: () => true, limits: { maxTotalTimeMs: 100 }, transport: async () => {
      requests++; return { status: 200, statusText: "", headers: [], body: toByteSource("ok"), async dispose() {} };
    },
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  now = 100; t.mock.timers.tick(100);
  const result = await pending;
  assert.equal(result.exitCode, 28);
  assert.equal(result.stdout, "ok");
  assert.equal(requests, 1);
});

test("parallel operations retain destination policy at every request", async () => {
  let requests = 0;
  const result = await run(operation({ parallel: true, operations: [operation({ urls: ["https://denied.test/"] })] }), {
    authorize: request => request.url === "https://example.test/", transport: async () => {
      requests++; return { status: 200, statusText: "", headers: [], body: toByteSource("ok"), async dispose() {} };
    },
  });
  assert.equal(requests, 1);
  assert.equal(result.stdout, "ok");
  assert.ok(result.stderr.includes("Network access denied"));
});

// GNU Wget manual, Exit Status: the lowest nonzero category takes precedence.
// curl instead reports the final transfer unless --fail-early is requested.
for (const download of [undefined, { spider: false, resume: false, noClobber: false, contentDisposition: false }]) {
  for (const statuses of [[403, 200], [200, 403], [403, 401], [401, 403]]) {
    test(`${download ? "wget" : "curl"} combines HTTP statuses ${statuses.join(",")}`, async () => {
      let requests = 0, disposed = 0;
      const result = await run(operation({
        urls: statuses.map((_, index) => `https://example.test/${index}`), fail: true,
        ...(download ? { download, authChallenge: true } : {}),
      }), { authorize: () => true, transport: async () => ({
        status: statuses[requests++]!, statusText: "", headers: [], body: toByteSource("ok"),
        async dispose() { disposed++; },
      }) });
      // This engine profile retains curl codes; Wget's entry point maps them before aggregation.
      const codes = statuses.map(status => status === 200 ? 0 : download && status === 401 ? 67 : 22);
      assert.equal(result.exitCode, download ? Math.min(...codes.filter(Boolean)) : codes.at(-1));
      assert.equal(result.stdout, statuses.includes(200) ? "ok" : "");
      assert.equal(requests, statuses.length);
      assert.equal(disposed, statuses.length);
    });
  }
}
