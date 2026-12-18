import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";

// dos2unix 7.5.1 and 7.5.8 prefer the last slash, falling back to a
// backslash only when the original filename contains no slash.
const paths = ["/dir\\name", "/plain", "C:\\dir\\windows", "bare"];

for (const [option, expected] of [
  ["-ip", ["dir\\name", "plain", "windows", "bare"].map(name => `       1       0       0  no_bom    text    ${name}\n`).join("")],
  ["-icp0", "dir\\name\0plain\0windows\0bare\0"],
] as const) {
  test(`dos2unix ${option} preserves filename bytes and record separators`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const name of paths) await writeFuseFile(fs, name.startsWith("/") ? name : `/${name}`, Buffer.from("A\r\n"));
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createLineEndingExecutor("dos2unix", { limits: { maxOutputBytes: Buffer.byteLength(expected) } })({
      command: "dos2unix", args: [option, ...paths], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }, {
      exitCode: 0, stdout: Buffer.from(expected), stderr: Buffer.alloc(0),
    });
  });
}
