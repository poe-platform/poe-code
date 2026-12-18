import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const rows = [
  { path: bytes("z"), type: "directory" },
  { path: bytes("z/file"), type: "file" },
  { path: bytes("a"), type: "directory" },
  { path: bytes("a/file"), type: "file" },
];
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a", "z"]) {
    await mkdirFusePath(fs, `/input/${name}`, { recursive: true });
    await writeFuseFile(fs, `/input/${name}/file`, new Uint8Array());
  }
  return fs;
}
async function run(fs: Awaited<ReturnType<typeof fixture>>, args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/input", ...args], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }, ...options,
  });
  return { ...result, stdout, stderr };
}

test("find uses one bounded tree scan and preserves lexical DFS output", async context => {
  const fs = await fixture();
  const scan = context.mock.fn(async () => rows);
  Reflect.set(fs, "scanTree", scan);
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  assert.deepEqual(await run(fs, ["-name", "file", "-type", "f", "-print"]), {
    exitCode: 0, stdout: "/input/a/file\n/input/z/file\n", stderr: "",
  });
  assert.equal(scan.mock.callCount(), 1);
  assert.deepEqual(lookup.mock.calls.map(call => new TextDecoder().decode(call.arguments[1])), ["input"]);
  assert.equal(forget.mock.callCount(), 1);
});

test("find resumes normal traversal only at a scan boundary", async context => {
  const fs = await fixture();
  const scan = context.mock.fn(async () => {
    if (scan.mock.callCount() >= 1) throw new FsError("ENOTSUP");
    return [rows[0], rows[1], { path: bytes("a"), type: "directory", fallback: true }];
  });
  Reflect.set(fs, "scanTree", scan);
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  assert.deepEqual(await run(fs, ["-type", "f", "-print"]), {
    exitCode: 0, stdout: "/input/a/file\n/input/z/file\n", stderr: "",
  });
  const names = lookup.mock.calls.map(call => new TextDecoder().decode(call.arguments[1]));
  assert.ok(names.includes("a"));
  assert.ok(!names.includes("z"));
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

for (const args of [["-depth"], ["-name", "a", "-prune", "-o", "-print"], ["-exec", "probe", "{}", ";"], ["-execdir", "probe", "{}", "+"]]) {
  test(`find leaves incompatible expressions on ordinary traversal: ${args.join(" ")}`, async context => {
    const fs = await fixture();
    const options = { invoke: async () => ({ exitCode: 0 }) };
    const expected = await run(fs, args, options);
    const scan = context.mock.fn(async () => rows);
    Reflect.set(fs, "scanTree", scan);
    assert.deepEqual(await run(fs, args, options), expected);
    assert.equal(scan.mock.callCount(), 0);
  });
}

for (const code of ["ENOTSUP", "EFBIG"] as const) {
  test(`find falls back when a bounded scan rejects ${code}`, async () => {
    const fs = await fixture();
    Reflect.set(fs, "scanTree", async () => { throw new FsError(code); });
    assert.deepEqual(await run(fs, ["-type", "f"]), {
      exitCode: 0, stdout: "/input/a/file\n/input/z/file\n", stderr: "",
    });
  });
}

for (const [name, result] of [
  ["absolute", [{ path: bytes("/escape"), type: "file" }]],
  ["dotdot", [{ path: bytes("../escape"), type: "file" }]],
  ["missing parent", [{ path: bytes("missing/file"), type: "file" }]],
  ["duplicate", [rows[0], rows[0]]],
  ["non-directory parent", [{ path: bytes("z"), type: "file" }, rows[1]]],
  ["boundary descendant", [{ path: bytes("z"), type: "directory", fallback: true }, rows[1]]],
  ["entry limit", Array.from({ length: 4097 }, (_, i) => ({ path: bytes(`file${i}`), type: "file" }))],
  ["path byte limit", [{ path: new Uint8Array(512 * 1024 + 1).fill(97), type: "file" }]],
] as const) {
  test(`find validates ${name} before using any scan output`, async () => {
    const fs = await fixture();
    Reflect.set(fs, "scanTree", async () => result);
    assert.deepEqual(await run(fs, ["-type", "f"]), {
      exitCode: 0, stdout: "/input/a/file\n/input/z/file\n", stderr: "",
    });
  });
}

test("find preserves finite maxdepth and rejects an over-deep scan", async context => {
  const fs = await fixture();
  const scan = context.mock.fn(async (_ino: unknown, _entries: number, depth: number) => {
    assert.equal(depth, 1);
    return rows;
  });
  Reflect.set(fs, "scanTree", scan);
  assert.deepEqual(await run(fs, ["-maxdepth", "1", "-type", "f"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(scan.mock.callCount(), 1);
});

test("find releases the retained root when cancelled during scan output", async context => {
  const fs = await fixture();
  Reflect.set(fs, "scanTree", async () => rows);
  const controller = new AbortController();
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  await assert.rejects(run(fs, ["-type", "f", "-print"], {
    signal: controller.signal,
    stdout: { async write() { controller.abort(); } },
  }), { name: "AbortError" });
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

for (const args of [["-type", "f", "-size", "0c"], ["-printf", "%p %s\n"]]) {
  test(`find uses complete scan metadata for ${args.join(" ")}`, async context => {
    const fs = await fixture();
    const expected = await run(fs, args);
    const observed = await Promise.all(rows.map(async row => ({ ...row, attr: await statFusePath(fs, `/input/${new TextDecoder().decode(row.path)}`, { followFinal: false }) })));
    const scan = context.mock.fn(async (_ino: unknown, _entries: number, _depth: number, options: { stat?: boolean }) => {
      assert.equal(options.stat, true);
      return observed;
    });
    Reflect.set(fs, "scanTree", scan);
    const lookup = context.mock.method(fs, "lookup");
    assert.deepEqual(await run(fs, args), expected);
    assert.equal(scan.mock.callCount(), 1);
    assert.deepEqual(lookup.mock.calls.map(call => new TextDecoder().decode(call.arguments[1])), ["input"]);
    Reflect.set(fs, "scanTree", async () => rows);
    assert.deepEqual(await run(fs, args), expected, "missing stat observations fall back before emitting descendants");
  });
}
