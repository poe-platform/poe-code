import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

function context(args: string[]): CommandContext {
  return {
    command: "find", args, cwd: "/", env: {},
    fs: new Proxy(createMemoryFuseFileSystem(), {
      get() { assert.fail("information must not access the filesystem"); },
    }),
    stdin: { [Symbol.asyncIterator]() { assert.fail("information must not read stdin"); } },
    signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    async invoke() { assert.fail("information must not execute commands"); },
  };
}

// Recorded GNU findutils 4.9 grammar: information exits during primary parsing,
// before later arguments, traversal, or expression evaluation.
const cases: [string[], "help" | "version"][] = [
  [["--help"], "help"], [["-help"], "help"],
  [["--version"], "version"], [["-version"], "version"],
  [["--", "--help"], "help"],
  [["-L", "/missing", "-false", "-a", "--help", "-bad"], "help"],
  [["(", "!", "-false", "-o", "--version", ")"], "version"],
  [["--help", "--version"], "help"], [["--version", "--help"], "version"],
  [["-name", "--help", "--version"], "version"],
  [["-exec", "child", "--help", ";", "--version"], "version"],
  [["-execdir", "child", "--help", "{}", "+", "--version"], "version"],
  [["-exec", "child", "+", "--help", ";", "--version"], "version"],
  [["-ok", "child", "--help", ";", "--version"], "version"],
  [["-files0-from", "-", "--help"], "help"],
  [["-newer", "/reference", "-fprint", "/output", "-delete", "--help"], "help"],
  [["-user", "nobody", "-group", "nogroup", "-nouser", "-nogroup", "--help"], "help"],
];
for (const [args, kind] of cases) test(`find information grammar: ${args.join(" ")}`, async () => {
  let stdout = "";
  const result = await createFindCommand().execute({ ...context(args),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(stdout.startsWith(kind === "help" ? "Usage: find " : "find (safe-bash virtual implementation)\n"));
  if (kind === "help") {
    for (const flag of ["-help", "--help", "-version", "--version", "-name", "-exec"]) assert.ok(stdout.includes(flag));
  }
  assert.ok(!stdout.includes("GNU findutils"));
});

for (const args of [["-bad", "--help"], ["--", "--", "--help"],
  ["-exec", "child", "--help"], ["-exec", "child", "+", "--version"],
  ["-maxdepth", "--help"]]) {
  test(`find preserves errors before an information primary: ${args.join(" ")}`, async () => {
    let stderr = "";
    const result = await createFindCommand().execute({ ...context(args),
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 2);
    assert.notEqual(stderr, "");
  });
}

test("information spellings remain literal predicate and action operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/--help", new Uint8Array());
  let stdout = "";
  const calls: string[][] = [];
  const result = await createFindCommand().execute({
    ...context(["/--help", "-name", "--help", "-printf", "--version", "-exec", "child", "--help", ";"]),
    fs,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, "--version");
  assert.deepEqual(calls, [["child", "--help"]]);
});

for (const outcome of ["success", "failure", "abort"] as const) {
  test(`information awaits output and releases memory on ${outcome}`, async () => {
    let started!: () => void, finish!: () => void;
    const writing = new Promise<void>(resolve => { started = resolve; });
    const writable = new Promise<void>(resolve => { finish = resolve; });
    const abort = new AbortController();
    const reason = new Error("cancel information");
    let held = 0, writes = 0, settled = false;
    const result = Promise.resolve(createFindCommand().execute({ ...context(["--help", "-exec", "child", ";"]),
      signal: abort.signal,
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
      stdout: { async write(bytes) {
        writes++;
        assert.ok(held >= bytes.length);
        started();
        await writable;
        if (outcome === "failure") throw new FsError("EPIPE");
      } },
    }));
    void result.then(() => { settled = true; }, () => { settled = true; });
    await Promise.race([writing, result.then(() => assert.fail("missing information output"))]);
    assert.equal(settled, false);
    if (outcome === "abort") abort.abort(reason);
    else finish();
    try {
      if (outcome === "abort") await assert.rejects(result, error => error === reason);
      else assert.equal((await result).exitCode, outcome === "success" ? 0 : 141);
      assert.equal(writes, 1);
      assert.equal(held, 0);
    } finally { finish(); }
  });
}

for (const denial of ["pre-abort", "work", "memory"] as const) {
  test(`information respects ${denial} denial`, async () => {
    const reason = new Error(denial);
    let held = 0, checks = 0;
    const ctx = context(["/", "-true", "--help"]);
    await assert.rejects(async () => createFindCommand().execute({ ...ctx,
      ...(denial === "pre-abort" ? { signal: AbortSignal.abort(reason) } : {}),
      checkBudget() { if (denial === "work" && ++checks === 3) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.notEqual(denial, "pre-abort");
        if (denial === "memory") throw reason;
        held += bytes; return () => { held -= bytes; };
      } },
    }), error => error === reason);
    assert.equal(held, 0);
  });
}

test("information stops on the owning output limit and releases memory", async () => {
  let held = 0, writes = 0, stderr = "";
  const result = await createFindCommand().execute({ ...context(["--help", "-delete"]),
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    stdout: { async write() { writes++; throw new FsError("EFBIG"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(writes, 1);
  assert.notEqual(stderr, "");
  assert.equal(held, 0);
});

test("large information expressions yield to cancellation without retaining memory", async () => {
  const abort = new AbortController();
  const reason = new Error("cancel argument inspection");
  let held = 0;
  const timer = setImmediate(() => abort.abort(reason));
  try {
    await assert.rejects(async () => createFindCommand().execute({
      ...context([...Array<string>(12000).fill("-true"), "--help"]), signal: abort.signal,
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    }), error => error === reason);
    assert.equal(held, 0);
  } finally { clearImmediate(timer); }
});
