import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

const reference = { atimeNs: 1709996400123456789n, mtimeNs: 1730563200987654321n };
const original = { atimeNs: 1000000000123456789n, mtimeNs: 1000000000987654321n };

// Recorded GNU Touch 9.4 results: spring access time, fall modification time.
for (const [timezone, date, atimeNs, mtimeNs] of [
  ["America/New_York", "1 day", 1710082800123456789n, 1730649600987654321n],
  ["America/New_York", "1 month", 1712674800123456789n, 1733155200987654321n],
  ["America/New_York", "1 year", 1741532400123456789n, 1762099200987654321n],
  ["America/New_York", "24 hours", 1710082800123456789n, 1730649600987654321n],
  ["America/New_York", "1 second", 1709996401123456789n, 1730563201987654321n],
  ["America/New_York", "0 days", 1709996400123456789n, 1730563200987654321n],
  ["UTC", "1 day", 1710082800123456789n, 1730649600987654321n],
  ["America/New_York", "2024-03-09 12:00:00 1 day", 1710086400000000000n, 1710086400000000000n],
] as const) for (const selection of [[], ["-a"], ["-m"]]) {
  test(`touch -r -d '${date}' ${selection.join(" ")} in ${timezone}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [path, times] of [["/reference", reference], ["/target", original]] as const) {
        await writeFuseFile(fs, path, new TextEncoder().encode(`${path} content`));
        const entry = await resolveFusePath(fs, path);
        try { await fs.setattr!(entry.ino, times); }
        finally { await entry.forget(); }
      }
      const values = createCommandArguments(["-r", "/reference", "-d", date, ...selection, "/target"]);
      let stdout = "", stderr = "";
      const result = await createTouchCommand().execute({
        command: "touch", args: values.args, argumentValues: values, cwd: "/", fs,
        env: { TZ: timezone, LC_ALL: "C" }, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
      const target = await statFusePath(fs, "/target");
      assert.equal(target.atimeNs, selection.includes("-m") ? original.atimeNs : atimeNs);
      assert.equal(target.mtimeNs, selection.includes("-a") ? original.mtimeNs : mtimeNs);
      const unchanged = await statFusePath(fs, "/reference");
      assert.equal(unchanged.atimeNs, reference.atimeNs);
      assert.equal(unchanged.mtimeNs, reference.mtimeNs);
      for (const path of ["/reference", "/target"]) {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), `${path} content`);
      }
    } finally { await fs.destroy(); }
  });
}
