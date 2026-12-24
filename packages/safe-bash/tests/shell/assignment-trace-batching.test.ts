import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { Runtime } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const count of [10, 1000, 4000]) {
  test(`xtrace batches ${count} literal assignments into bounded file writes`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const assignments = Array.from({ length: count }, (_, i) => `a${i}=x`);
    const expected = assignments.map(value => `+ ${value}\n`).join("");
    const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
    const result = await shell.exec(`exec 2>/trace; set -x; ${assignments.join(" ")}; set +x`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/trace")), expected + "+ set +x\n");
    assert.equal(writes.mock.callCount(), Math.ceil(expected.length / 16384) + 1);
    assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
  });
}

for (const [name, source] of [
  ["readonly failure midway", "readonly b; set -x; a=x c=y b=z d=unreached"],
  ["expansion failure midway", "set -ux; a=x b=y c=$missing d=unreached"],
  ["integer assignment failure", "declare -i n; set -x; a=x b=y n='1/0' c=unreached"],
  ["substitution output", "set -x; a=x b=y c=$(err marker) d=z; set +x"],
  ["PS4 side effects", "PS4='$(err marker)$((++n)) '; set -x; a=x b=y c=z; set +x"],
  ["PS4 diagnostics", "PS4='${missing} '; set -ux; a=x b=y c=z; set +x"],
  ["PS4 changes", "set -x; a=x PS4='$a ' a=y b=z; set +x"],
  ["quoting and Unicode", "set -x; a='é😀' b=\"two words\" c=\"a'b\" d=''; set +x"],
  ["array and nameref assignments", "declare -a arr; declare -n ref=arr; set -x; a=x b=y arr[0]=z ref=q c=end; set +x"],
  ["command prefix and shared descriptors", "set -x; a=x b=y err marker; set +x"],
] as const) {
  test(`buffered assignment traces preserve ${name}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const expected = await shell.exec(source);
    const actual = await shell.exec(`exec 2>/trace; ${source}`);
    assert.equal(actual.exitCode, expected.exitCode);
    assert.equal(actual.stdout, expected.stdout);
    assert.equal(actual.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/trace"), expected.stderrBytes);
  });
}

test("assignment traces are visible to the next substitution and before redirect truncation", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('exec 2>/trace; set -x; a=x b=y c=$(pass </trace); set +x; say "$c"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "+ a=x\n+ b=y\n++ pass\n");
  const truncated = await shell.exec("exec 2>/trace; set -x; a=x b=y 2>/trace; set +x");
  assert.equal(truncated.exitCode, 0, truncated.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/trace")), "\0".repeat(12) + "+ set +x\n");
});

test("buffered assignment traces preserve per-line output admission", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec("exec 2>/trace; set -x; a=x b=y c=z", { limits: { maxOutputBytes: 12 } }),
    error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/trace")), "+ a=x\n+ b=y\n");
});

test("buffered assignment traces drain short file writes", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const write = fs.write!;
  fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 3), options);
  const result = await shell.exec("exec 2>/trace; set -x; a=x b=y c=z; set +x");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/trace")), "+ a=x\n+ b=y\n+ c=z\n+ set +x\n");
});

for (const code of ["EBADF", "EIO"] as const) {
  test(`buffered assignment traces preserve ${code} handling`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    fs.write = async () => { throw new FsError(code, { message: "trace write failed" }); };
    const result = await shell.exec("{ set -x; a=x b=y c=z; set +x; } 2>/trace; say $?");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "1\n");
    assert.equal(result.stderr, code === "EBADF" ? "" : "+ say 1\n");
  });
}

test("assignment trace file failure retains its short written prefix without retrying", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const write = fs.write!;
  let calls = 0;
  fs.write = (ino, fh, offset, bytes, options) => {
    if (++calls > 1) throw new FsError("EIO", { message: "trace write failed" });
    return write(ino, fh, offset, bytes.subarray(0, 3), options);
  };
  const result = await shell.exec("{ set -x; a=x b=y c=z; set +x; } 2>/trace");
  assert.equal(result.exitCode, 1);
  assert.equal(calls, 2, "one short write and one failed remainder");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/trace")), "+ a");
});

test("parse exhaustion preserves the preceding assignment traces", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const trace = Runtime.prototype["trace"];
  let calls = 0, maximum = 0;
  const tracked = t.mock.method(Runtime.prototype, "trace", function (this: Runtime, ...args: Parameters<typeof trace>) {
    if (++calls === 3) maximum = this.budget.parsing.admittedUnits;
    return trace.apply(this, args);
  });
  const source = "exec 2>/trace; set -x; a=x b=y c=z";
  assert.equal((await shell.exec(source)).exitCode, 0);
  tracked.mock.restore();
  await assert.rejects(shell.exec(source, { limits: { maxParseUnits: maximum } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/trace")), "+ a=x\n+ b=y\n");
});
