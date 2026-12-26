import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

const query = `duckdb -csv -header -c "select category, sum(amount) as total from read_csv('data.csv') group by category order by category"`;
const csv = "amount,category\n" + Array.from({ length: 1000 }, (_, i) => `${i},g${i % 5}\n`).join("");
const expected = "category,total\ng0,99500\ng1,99700\ng2,99900\ng3,100100\ng4,100300\n";

test("forceNative DuckDB admits long unselected fields within 64 MiB", async () => {
  for (const size of [131072, 261120, 262144, 524288]) {
    const prefix = "category,amount,padding\ngroup,7,";
    const data = prefix + "x".repeat(size - prefix.length - 1) + "\n";
    const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/data.csv": data } });
    try {
      shell.setLimits({ maxMemoryBytes: 64 * 1024 * 1024, maxLoopIterations: 2000000 });
      const result = await shell.exec(query);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "category,total\ngroup,7\n", ""]);
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  }
});

test("forceNative DuckDB releases rows but accounts for retained groups", async () => {
  for (const distinct of [false, true]) {
    const data = "category,amount,padding\n" + Array.from({ length: 1000 }, (_, i) =>
      `g${String(distinct ? i : 0).padStart(4, "0")},1,${"x".repeat(64)}\n`).join("");
    const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/data.csv": data } });
    try {
      shell.setLimits({ maxMemoryBytes: 256 * 1024 });
      if (distinct) {
        await assert.rejects(shell.exec(query), { name: "ShellLimitError", limit: "maxMemoryBytes" });
      } else {
        const result = await shell.exec(query);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "category,total\ng0000,1000\n", ""]);
      }
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  }
});

test("forceNative DuckDB matches the recorded original fixture without a companion", async () => {
  const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/data.csv": csv } });
  try {
    const result = await shell.exec(query);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    assert.equal(createHash("sha256").update(result.stdoutBytes).digest("hex"), "256cb80968d78d9f3bfea198dba200d6c384181989a08aba3bafca9e06430729");
    for (const command of [query.replace("data.csv", "missing.csv"), query.replace("sum(amount)", "avg(amount)")]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
    }
    for (const [limit, value] of [["maxOutputBytes", 61], ["maxInputBytes", 100], ["maxMemoryBytes", 128], ["maxLoopIterations", 200]]) {
      shell.setLimits({ maxOutputBytes: 1024, maxInputBytes: 16384, maxMemoryBytes: 64 * 1024 * 1024, maxLoopIterations: 100000, [limit]: value });
      await assert.rejects(shell.exec(query), { name: "ShellLimitError", limit });
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("DuckDB reads the caller SafeFS and cancels during a file read", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.csv", new TextEncoder().encode(csv));
  const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/data.csv": "wrong filesystem" } });
  try {
    const result = await shell.exec(query, { fs });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    const controller = new AbortController();
    const read = fs.read.bind(fs);
    fs.read = async (...args) => {
      const bytes = await read(...args);
      controller.abort(new Error("cancel DuckDB file read"));
      return bytes;
    };
    await assert.rejects(shell.exec(query, { fs, signal: controller.signal }), { message: "cancel DuckDB file read" });
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
