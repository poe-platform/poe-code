import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBoundedRegexProvider, type BoundedRegexProviderOptions } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommand } from "./index.js";

const quotas = [
  ["maxInputBytes", "input byte limit exceeded", false],
  ["maxPatternBytes", "pattern byte limit exceeded", true],
  ["maxWork", "ERE profile limit exceeded: work (1)", true],
  ["maxStates", "ERE profile limit exceeded: states (1)", true],
  ["maxAllocationUnits", "ERE profile limit exceeded: allocationUnits (1)", true],
  ["maxResultBytes", "result byte limit exceeded", false],
] as const;

async function run(args: readonly string[], limits?: BoundedRegexProviderOptions) {
  let stdout = "", stderr = "", pulls = 0, closed = false;
  const command = createGrepCommand(limits === undefined ? {} : { regexExecutor: createBoundedRegexProvider(limits) });
  const result = await command.execute({
    command: "grep", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: (async function* () {
      try { pulls++; yield new TextEncoder().encode("aa\n"); }
      finally { closed = true; }
    })(),
    stdout: { async write(bytes) { await Promise.resolve(); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr, pulls, closed };
}

for (const pattern of ["aa", "^aa"]) {
  for (const [limit, diagnostic, admission] of quotas) {
    for (const flags of [[], ["-G"]]) test(`grep ${[...flags, pattern].join(" ")} enforces provider ${limit}`, async () => {
      const result = await run([...flags, pattern], { [limit]: 1 });
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
      // Anchored literal state accounting occurs during matching, not compilation.
      const beforeInput = admission && !(pattern === "^aa" && limit === "maxStates");
      assert.equal(result.pulls, beforeInput ? 0 : 1);
      assert.equal(result.closed, !beforeInput);
    });
  }
  for (const limits of [undefined, {}, Object.fromEntries(quotas.map(([key]) => [key, Infinity]))]) {
    for (const flags of [[], ["-G"]]) test(`grep ${[...flags, pattern].join(" ")} accepts ${limits === undefined ? "default" : (Object.keys(limits).length ? "Infinity" : "omitted")} provider limits`, async () => {
      assert.deepEqual(await run([...flags, pattern], limits), {
        exitCode: 0, stdout: "aa\n", stderr: "", pulls: 1, closed: true,
      });
    });
  }
}

for (const finite of [false, true]) test(`grep awaits output and closes input on binary early return (${finite ? "finite" : "default"} provider)`, async () => {
  let closed = false, stderr = "";
  const result = await createGrepCommand(finite ? { regexExecutor: createBoundedRegexProvider({ maxWork: 10000 }) } : {}).execute({
    command: "grep", args: ["aa"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: (async function* () {
      try {
        yield Uint8Array.of(0, 97, 97, 10);
        assert.fail("must not read beyond a binary match");
      } finally { closed = true; }
    })(),
    stdout: { async write() { assert.fail("binary data must not reach stdout"); } },
    stderr: { async write(bytes) { await Promise.resolve(); stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stderr, closed }, { exitCode: 0, stderr: "grep: (standard input): binary file matches\n", closed: true });
});

test("grep honors a custom provider for plain ASCII and releases its worker", async () => {
  const provider = createBoundedRegexProvider({ maxPatternBytes: 1 });
  let created = 0, terminated = 0, stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  const result = await createGrepCommand({ regexExecutor: { createWorker(options) {
    created++;
    const worker = provider.createWorker(options);
    const terminate = worker.terminate.bind(worker);
    worker.terminate = async () => { await terminate(); terminated++; };
    return worker;
  } } }).execute({
    command: "grep", args: ["aa"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    stdin: { [Symbol.asyncIterator]() { assert.fail("pattern admission must precede input"); } },
    stdout: { async write() { assert.fail("rejected patterns must not produce output"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  for (const cleanup of cleanups) await cleanup();
  assert.equal(result.exitCode, 2);
  assert.ok(stderr.includes("pattern byte limit exceeded"), stderr);
  assert.equal(created, 1);
  assert.equal(terminated, 1);
});
