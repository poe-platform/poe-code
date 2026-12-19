import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const count of [100, 1000, 3000]) test(`select batches ${count} choices into bounded file writes`, async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const words = Array.from({ length: count }, (_, index) => `x${index}`).join(" ");
  const source = `select v in ${words}; do say "$v"; break; done`;
  const expected = await shell.exec(source, { stdin: "1\n" });
  const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
  const result = await shell.exec(`${source} 2>/log`, { stdin: "1\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x0\n");
  assert.equal(result.stderr, "");
  const actual = await readFuseFile(fs, "/log");
  assert.deepEqual(actual, expected.stderrBytes);
  assert.equal(writes.mock.callCount(), Math.ceil((actual.length - 3) / 16384) + 1);
  assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
});

for (const [locale, expected] of [
  ["C", "312920ff0920342920610a322920c3a90920352920620a332920f09f98800920362920630a503e"],
  ["C.UTF-8", "312920ff20202020342920610a322920c3a9202020352920620a332920f09f98802020362920630a503e"],
] as const) test(`redirected select preserves raw labels and column layout in ${locale}`, async t => {
  const { shell, fs } = setup({ env: { LC_ALL: locale, COLUMNS: "20" } });
  t.after(() => shell.dispose());
  const result = await shell.exec("PS3='P>'; select x in $'\\377' $'\\303\\251' $'\\360\\237\\230\\200' a b c; do break; done 2>/log", { stdin: "1\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/log")).toString("hex"), expected);
});

for (const redirect of ["2>/log", "3>/log 2>&3", "2<>/log"]) test(`select flushes before prompts and input, including redisplay with ${redirect}`, async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const menu = "1) a\n2) b\n";
  const write = fs.write!;
  let prompts = 0;
  t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write", async (...args: Parameters<typeof write>) => {
    if (new TextDecoder().decode(args[3]) === "P>") {
      prompts++;
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), (menu + "P>").repeat(prompts - 1) + menu);
    }
    return write(...args);
  });
  const stdin = { async *[Symbol.asyncIterator]() {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), menu + "P>");
    yield Uint8Array.of(10);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), (menu + "P>").repeat(2));
    yield Uint8Array.of(49, 10);
  } };
  const result = await shell.exec(`PS3='P>'; select x in a b; do say "$x"; break; done ${redirect}`, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\n");
  assert.equal(prompts, 2);
});

for (const maxOutputBytes of [3, 4, 5, 8, 10]) test(`select preserves the admitted file prefix at output limit ${maxOutputBytes}`, async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = "select x in a b; do break; done";
  const chunks: Uint8Array[] = [];
  const limited = (error: unknown) => error instanceof ShellLimitError && error.limit === "maxOutputBytes";
  await assert.rejects(shell.exec(source, { stdin: "1\n", stderr: { async write(bytes) { chunks.push(bytes.slice()); } }, limits: { maxOutputBytes } }), limited);
  await assert.rejects(shell.exec(`${source} 2>/log`, { stdin: "1\n", limits: { maxOutputBytes } }), limited);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/log")), Buffer.concat(chunks));
});

test("select drains short file writes", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const write = fs.write!;
  t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write", (...[ino, fh, offset, bytes, options]: Parameters<typeof write>) => write(ino, fh, offset, bytes.subarray(0, 2), options));
  const result = await shell.exec("select x in a b; do break; done 2>/log", { stdin: "1\n", limits: { maxOutputBytes: 13 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "1) a\n2) b\n#? ");
});

test("select stops on a partial menu write failure before prompting or reading input", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const write = fs.write!;
  let calls = 0;
  t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write", (...[ino, fh, offset, bytes, options]: Parameters<typeof write>) => {
    if (++calls > 1) throw false;
    return write(ino, fh, offset, bytes.subarray(0, 2), options);
  });
  let acquired = false;
  const stdin = { async *[Symbol.asyncIterator]() { acquired = true; yield Uint8Array.of(49, 10); } };
  const result = await shell.exec("select x in a b; do say wrong; done 2>/log", { stdin });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(acquired, false);
  assert.equal(calls, 2);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "1)");
});

test("select splits a multibyte label across bounded writes without changing bytes", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const label = "é".repeat(8192);
  const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
  const result = await shell.exec(`select x in '${label}'; do break; done 2>/log`, { stdin: "1\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/log"), new TextEncoder().encode(`1) ${label}\n#? `));
  assert.deepEqual(writes.mock.calls.map(call => call.arguments[3].length), [16384, 4, 3]);
});

test("select preserves cancellation during a menu flush without reading input", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = { cancelled: "select menu" };
  const write = fs.write!;
  const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write", async (...args: Parameters<typeof write>) => {
    const count = await write(...args);
    controller.abort(reason);
    return count;
  });
  let acquired = false;
  const stdin = { async *[Symbol.asyncIterator]() { acquired = true; yield Uint8Array.of(49, 10); } };
  await assert.rejects(shell.exec("select x in a b; do break; done 2>/log", { stdin, signal: controller.signal }), error => error === reason);
  assert.equal(acquired, false);
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "1) a\n2) b\n");
});
