import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { Budget } from "safe-bash-table-text-engine/table-text/internal";
import { createJoinCommand } from "./index.js";

for (const prefix of [[], ["-o", "0"], ["-o", "0", "0"]]) {
  test(`join admits output fields before slicing the next specification: ${JSON.stringify(prefix)}`, async t => {
    const format = "0,0,0,0,0,0,0,0";
    const checks = t.mock.method(Budget.prototype, "check");
    const slice = String.prototype.slice;
    let slices = 0;
    t.mock.method(String.prototype, "slice", function (this: string, start?: number, end?: number) {
      if (this === format) slices++;
      return slice.call(this, start, end);
    });
    const fs = createMemoryFuseFileSystem();
    const open = t.mock.method(fs, "open");
    const lookup = t.mock.method(fs, "lookup");
    const stdout = t.mock.fn(async (_bytes: Uint8Array) => {});
    let stderr = "";
    const result = await createJoinCommand({ limits: { maxFields: prefix.length > 2 ? 2 : 1 } }).execute({
      command: "join", args: [...prefix, "-o", format, "left", "right"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { write: stdout },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes("table-text field limit exceeded"), stderr);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(lookup.mock.callCount(), 0);
    assert.equal(stdout.mock.callCount(), 0);
    assert.deepEqual(checks.mock.calls.filter(call => call.arguments[2] === "field").map(call => call.arguments[0]),
      prefix.length > 2 ? [1, 2, 3] : [1, 2]);
    assert.equal(slices, prefix.length === 2 ? 0 : 1, "reject before slicing an over-limit field");
  });
}

for (const separator of [",", " ", "\t", "\u1680", "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2008", "\u2009", "\u200a", "\u205f", "\u3000"]) {
  test(`join preserves output grammar at exact field limits: ${JSON.stringify(separator)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/left", new TextEncoder().encode("a\n"));
    await writeFuseFile(fs, "/right", new TextEncoder().encode("a\n"));
    for (const [args, maxFields, expected] of [
      [["-o", "0"], 1, "a\n"],
      [["-o", `0${separator}`], 1, "a\n"],
      [["-o", `0${separator}2.+1`], 2, "a a\n"],
      [["-o", `0${separator}2.+1${separator}`], 2, "a a\n"],
      [["-o", `0${separator}`, "-o", "1.1"], 2, "a a\n"],
      [["-o", `0${separator}${separator}1.1`], 3, undefined],
      [["-o", `0${separator}${separator}`], 2, undefined],
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createJoinCommand({ limits: { maxFields } }).execute({
        command: "join", args: [...args, "/left", "/right"], cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, expected === undefined ? 1 : 0, stderr);
      assert.equal(stdout, expected ?? "");
      assert.equal(stderr, expected === undefined ? "join: invalid file number in field spec: ''\n" : "");
    }
  });
}
