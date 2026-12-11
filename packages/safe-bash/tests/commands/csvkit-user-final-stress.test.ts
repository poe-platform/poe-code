import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import test from "node:test";
import assert from "node:assert/strict";
import { utf8Codec } from "safe-bash-command-csvkit";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

const bindings = {
  codecs: [utf8Codec],
  locale: { profile: "C", timezone: "UTC", formatNumber: () => { throw new Error("unqualified locale"); } },
  clock: { now: () => 0 },
  terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 }
};

test("all fourteen version commands leave borrowed input unread and named files untouched", async () => {
  const fs = createMemoryFuseFileSystem();
  const native = { ...fs,
    async read() { assert.fail("version must not read named input"); },
    async open() { assert.fail("version must not probe named input"); }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  try {
    for (const name of ["csvclean", "csvcut", "csvformat", "csvgrep", "csvjoin", "csvjson", "csvlook", "csvpy", "csvsort", "csvsql", "csvstack", "csvstat", "in2csv", "sql2csv"]) {
      const result = await shell.exec(`${name} /unused.csv --version`, {
        // ShellInput acquires the caller iterator before command dispatch;
        // csvkit must leave that borrowed iterator unread.
        stdin: { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
          return { async next() { assert.fail("version must not advance borrowed stdin"); } };
        } }
      });
      assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        status: 0, stdout: `${name} 2.2.0\n`, stderr: ""
      });
    }
  } finally { await shell.dispose(); }
});

test("csvcut accepts empty chunks between split UTF-8 bytes without requiring an iterator return hook", async () => {
  const bytes = new TextEncoder().encode("a,b\n😀,é\n");
  let advances = 0;
  const source = { [Symbol.asyncIterator]() {
    let index = 0;
    return { async next(): Promise<IteratorResult<Uint8Array>> {
      advances++;
      if (index >= bytes.length * 2) return { done: true, value: undefined };
      const step = index++;
      return { done: false, value: step % 2 === 0 ? new Uint8Array() : bytes.slice(Math.floor(step / 2), Math.floor(step / 2) + 1) };
    } };
  } };
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(csvkitCommands(bindings));
  try {
    const result = await shell.exec("csvcut", { stdin: source });
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      status: 0, stdout: "a,b\n😀,é\n", stderr: ""
    });
    assert.equal(advances, bytes.length * 2 + 1);
  } finally { await shell.dispose(); }
});

test("csvcut cancellation rejects late named bytes and releases the admitted handle exactly once", async () => {
  const fs = createMemoryFuseFileSystem();
  let announce!: () => void, release!: () => void;
  const admitted = new Promise<void>(resolve => { announce = resolve; });
  const next = new Promise<Uint8Array>(resolve => {
    release = () => resolve(new TextEncoder().encode("a\nlate\n"));
  });
  let returns = 0, written = "";
  await writeFuseFile(fs, "/late.csv", new Uint8Array());
  const core = fs;
  const native = {
    ...core,
    async read(...args: Parameters<typeof core.read>) {
      const signal = args[4]?.signal;
      signal?.addEventListener("abort", release, { once: true });
      announce();
      try { return await next; }
      finally { signal?.removeEventListener("abort", release); }
    },
    async release(...args: Parameters<typeof core.release>) { returns++; await core.release(...args); }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  const controller = new AbortController();
  const reason = new Error("cancel before late bytes");
  const execution = shell.exec("csvcut /late.csv", {
    signal: controller.signal,
    stdout: { async write(bytes) { written += new TextDecoder().decode(bytes); } }
  });
  const rejected = assert.rejects(execution, failure => failure === reason);
  try {
    await admitted;
    controller.abort(reason);
    await rejected;
    assert.equal(written, "");
    assert.equal(returns, 1);
    const version = await shell.exec("csvcut --version");
    assert.deepEqual({ status: version.exitCode, stdout: version.stdout, stderr: version.stderr }, {
      status: 0, stdout: "csvcut 2.2.0\n", stderr: ""
    });
  } finally { release(); await rejected; await shell.dispose(); }
  assert.equal(returns, 1);
});
