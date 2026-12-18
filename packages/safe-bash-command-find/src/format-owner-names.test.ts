import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext, passwd?: string, group?: string) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  Reflect.deleteProperty(fs, "openSnapshot");
  await mkdirFusePath(fs, "/etc");
  await mkdirFusePath(fs, "/input");
  for (const name of ["known", "unknown", "zero"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
  for (const [path, text] of [["/etc/passwd", passwd], ["/etc/group", group]]) {
    if (text !== undefined) await writeFuseFile(fs, path!, new TextEncoder().encode(text));
  }
  const lookup = fs.lookup.bind(fs);
  const observed = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    return { ...entry, attr: { ...entry.attr, mtimeNs: 0n, allocatedBytes: 0n, uid: name === "zero" ? 0 : name === "unknown" ? 70 : 7, gid: name === "zero" ? 0 : name === "unknown" ? 80 : 8 } };
  });
  let held = 0;
  async function run(args: string[], options: Partial<CommandContext> = {}) {
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args, cwd: "/", env: { USER: "host-user", GROUP: "host-group" }, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { assert.ok(bytes.length <= 4096); stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
      ...options,
    });
    assert.equal(held, 0);
    return { ...result, stdout, stderr };
  }
  return { fs, run, observed, get held() { return held; } };
}

// GNU findutils 4.9.0 Ownership Directives: names by ID, decimal fallback.
test("printf owner names resolve virtual IDs once across records and actions", async t => {
  const { run, observed } = await fixture(t, "alice:x:7:8::/:/bin/sh\n", "staff:x:8:\n");
  assert.deepEqual(await run(["/input", "-mindepth", "1", "-printf", "%u %g ", "-printf", "%U %G %f\\n"]), {
    exitCode: 0, stdout: "alice staff 7 8 known\n70 80 70 80 unknown\n0 0 0 0 zero\n", stderr: "",
  });
  for (const name of ["passwd", "group"]) assert.equal(observed.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === name).length, 1);
});

test("printf resolves groups without passwd and does not confuse numeric names with IDs", async t => {
  const { run } = await fixture(t, undefined, "8:x:99:\n007:x:8:\n");
  assert.deepEqual(await run(["/input/known", "-printf", "%u %g %G"]), { exitCode: 0, stdout: "7 007 8", stderr: "" });
  const users = await fixture(t, "7:x:99:8::/:/bin/sh\n008:x:7:8::/:/bin/sh\n", undefined);
  assert.deepEqual(await users.run(["/input/known", "-printf", "%u %g %U"]), { exitCode: 0, stdout: "008 8 7", stderr: "" });
});

test("printf name fields share string width and precision and fprintf output", async t => {
  const { fs, run } = await fixture(t, "alice:x:7:8::/:/bin/sh\n", "staff:x:8:\n");
  assert.deepEqual(await run(["/input/known", "-fprintf", "/out", "[%08u][%-8g][%5.2u][%.0g]"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "[   alice][staff   ][   al][]");
});

for (const [directive, field] of [["u", "uid"], ["g", "gid"]] as const) {
  test(`printf %${directive} diagnoses absent metadata and continues`, async t => {
    const { fs, run } = await fixture(t);
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      if (new TextDecoder().decode(args[1]) === "known") Reflect.deleteProperty(entry.attr, field);
      return entry;
    });
    const result = await run(["/input/known", "/input/unknown", "-printf", `%${directive}\\n`]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, field === "uid" ? "70\n" : "80\n");
    assert.ok(result.stderr.includes(`${field} unavailable`), result.stderr);
  });
}

test("numeric fields and unselected name actions do not read virtual accounts", async t => {
  const { fs, run } = await fixture(t);
  t.mock.method(fs, "open", async () => assert.fail("unneeded account lookup"));
  assert.deepEqual(await run(["/input/known", "-printf", "%U %G", "-false", "-printf", "%u %g"]), { exitCode: 0, stdout: "7 8", stderr: "" });
});

for (const failure of ["output", "abort", "admission", "read"] as const) {
  test(`owner names close accounts and release memory after ${failure}`, async t => {
    const state = await fixture(t, "alice:x:7:8::/:/bin/sh\n", "staff:x:8:\n");
    const open = t.mock.method(state.fs, "open"), release = t.mock.method(state.fs, "release"), forget = t.mock.method(state.fs, "forget");
    const controller = new AbortController();
    const reason = new FsError("EIO", { message: "stop owner names" });
    let writes = 0, held = 0;
    if (failure === "read") t.mock.method(state.fs, "read", async () => { throw reason; });
    const result = state.run(["/input/known", "-printf", "%8192u %g"], {
      signal: controller.signal,
      ...(failure === "admission" ? { memoryBudget: { reserve(bytes: number) {
        if (open.mock.callCount() > 0) throw reason;
        held += bytes; return () => { held -= bytes; };
      } } } : {}),
      stdout: { async write(bytes) {
        writes++;
        assert.ok(bytes.length <= 4096);
        if (failure === "abort") controller.abort(reason);
        else throw reason;
      } },
    });
    if (failure === "abort" || failure === "admission") await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, 1);
    assert.equal(writes, failure === "read" || failure === "admission" ? 0 : 1);
    assert.equal(state.held, 0);
    assert.equal(held, 0);
    assert.equal(release.mock.callCount(), open.mock.callCount());
    const lookups = await Promise.allSettled(state.observed.mock.calls.map(call => call.result));
    assert.equal(forget.mock.callCount(), lookups.filter(result => result.status === "fulfilled").length);
  });
}

test("printf and listing share cached accounts including failed lookups", async t => {
  const { fs, run, observed } = await fixture(t, "alice:x:7:8::/:/bin/sh\n", "staff:x:8:\n");
  const result = await run(["/input/known", "-printf", "%u %g\\n", "-ls"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith("alice staff\n"), result.stdout);
  for (const name of ["passwd", "group"]) assert.equal(observed.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === name).length, 1);
  const read = t.mock.method(fs, "read", async () => { throw new FsError("EIO"); });
  const failed = await run(["/input/known", "/input/unknown", "-printf", "%u"]);
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.equal(read.mock.callCount(), 1);
});

test("printf streams names spanning account chunks and keeps the first valid ID", async t => {
  const name = "é".repeat(4096);
  const { run } = await fixture(t, `invalid:x:7x:8::/:/bin/sh\n${name}:x:7:8::/:/bin/sh\nalias:x:7:8::/:/bin/sh`, "staff:x:8:");
  assert.deepEqual(await run(["/input/known", "-printf", "%u %g"]), { exitCode: 0, stdout: name + " staff", stderr: "" });
});
