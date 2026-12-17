import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

test("touch help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createTouchCommand().execute({
  command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});


test("touch preserves exact reference timestamps on an inode-only filesystem", async () => {
 const backing = createMemoryFuseFileSystem();
 await writeFuseFile(backing, "/reference", new Uint8Array());
 const fs = backing;
 const entry = await fs.lookup(fs.root, new TextEncoder().encode("reference"));
 await fs.setattr!(entry.ino, { atimeNs: 123000000n, mtimeNs: 987000000n });
 await fs.forget(entry.ino, 1);
 const values = createCommandArguments(["-r", "/reference", "/new"]);
 let diagnostic = "";
 const result = await createTouchCommand().execute({
  command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
  stdin: toByteSource(""), stdout: { async write() {} },
  stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, diagnostic);
 const created = await fs.lookup(fs.root, new TextEncoder().encode("new"));
 assert.equal(created.attr.atimeNs, 123000000n);
 assert.equal(created.attr.mtimeNs, 987000000n);
 await fs.forget(created.ino, 1);
 await fs.destroy();
});

for (const [date, expected] of [
 ["2020-01-02 03:04:05.125", 1577934245125000000n],
 ["2021-02-03 04:05:06.25", 1612325106250000000n],
 ["1960-01-02 03:04:05.125", -315521754875000000n],
] as const) test(`touch preserves fractional milliseconds for ${date}`, async () => {
 const backing = createMemoryFuseFileSystem();
 const fs = backing;
 const values = createCommandArguments(["-d", date, "/new"]);
 let diagnostic = "";
 const result = await createTouchCommand().execute({
  command: "touch", args: values.args, argumentValues: values, cwd: "/", env: { TZ: "UTC" }, fs,
  stdin: toByteSource(""), stdout: { async write() {} },
  stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, diagnostic);
 const created = await fs.lookup(fs.root, new TextEncoder().encode("new"));
 assert.equal(created.attr.atimeNs, expected);
 assert.equal(created.attr.mtimeNs, expected);
 await fs.forget(created.ino, 1);
 await fs.destroy();
});

for (const operand of ["-", "./-"]) test(`touch ${operand} distinguishes stdout from a literal filename`, async () => {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/output", new TextEncoder().encode("retained"));
 const values = createCommandArguments(["-d", "2020-01-02 03:04:05", operand]);
 let output = "", diagnostic = "";
 const result = await createTouchCommand().execute({
  command: "touch", args: values.args, argumentValues: values, cwd: "/", env: { TZ: "UTC" }, fs,
  stdin: toByteSource(""), stdoutFile: { path: "/output" },
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, diagnostic);
 assert.equal(output, "");
 assert.equal(diagnostic, "");
 const target = await fs.lookup(fs.root, new TextEncoder().encode(operand === "-" ? "output" : "-"));
 assert.equal(target.attr.mtimeNs, 1577934245000000000n);
 assert.equal(target.attr.size, operand === "-" ? 8n : 0n);
 await fs.forget(target.ino, 1);
 if (operand === "-") await assert.rejects(fs.lookup(fs.root, new TextEncoder().encode("-")), { code: "ENOENT" });
 await fs.destroy();
});

test("touch refuses stdout without a filesystem target without creating a dash file", async () => {
 const fs = createMemoryFuseFileSystem();
 const values = createCommandArguments(["-"]);
 let diagnostic = "";
 const result = await createTouchCommand().execute({
  command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
  stdin: toByteSource(""), stdout: { async write() { assert.fail("unexpected output"); } },
  stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 1);
 assert.match(diagnostic, /standard output/);
 await assert.rejects(fs.lookup(fs.root, new TextEncoder().encode("-")), { code: "ENOENT" });
 await fs.destroy();
});
