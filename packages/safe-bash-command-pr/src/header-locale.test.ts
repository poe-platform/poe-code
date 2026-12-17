import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrCommand } from "./index.js";

// Compact GNU coreutils 9.4 recordings: pr -l12 -w40, one input line.
const ending = "\n\n\na\n\n\n\n\n\n\n";
for (const [locale, title, header] of [
  ["C", "TITLE", "X              TITLE              Page 1"],
  ["C", "界", "X               界               Page 1"],
  ["C.UTF-8", "é", "X                é                Page 1"],
  ["C.UTF-8", "界", "X               界                Page 1"],
  ["C.utf8", "e\u0301", "X                e\u0301                Page 1"],
  ["C.utf8", "😀", "X               😀                Page 1"],
  ["C.UTF-8", "\u200b", "X                \u200b                 Page 1"],
  ["C.UTF-8", "x\ty", "X               x\ty                Page 1"],
] as const) {
  test(`pr header display width in ${locale}: ${JSON.stringify(title)}`, async () => {
    const values = createCommandArguments(["-l12", "-w40", "-D", "X", "-h", title]);
    let stdout = "", stderr = "";
    const result = await createPrCommand({ clock: () => 946684800000 }).execute({
      command: "pr", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: locale, TZ: "UTC" },
      fs: createMemoryFuseFileSystem(), stdin: toByteSource("a\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: `\n\n${header}${ending}`, stderr: "", exitCode: 0 });
  });
}

for (const { env, format, header } of [
  { env: { LC_ALL: "C", TZ: "UTC" }, header: "2000-01-01 00:00     界.txt      Page 1" },
  { env: { LC_ALL: "C", TZ: "America/New_York" }, header: "1999-12-31 19:00     界.txt      Page 1" },
  { env: { LANG: "C.utf8", TZ: "Asia/Kathmandu" }, header: "2000-01-01 05:45      界.txt      Page 1" },
  { env: { LC_CTYPE: "C.UTF-8", LC_TIME: "C", TZ: "UTC" }, format: "界", header: "界             界.txt             Page 1" },
  { env: { LC_ALL: "C", TZ: "EST5EDT,M3.2.0,M11.1.0", POSIXLY_CORRECT: "1" }, header: "Dec 31 19:00 1999     界.txt     Page 1" },
  { env: { LC_ALL: "C", TZ: "America/New_York" }, format: "%Y-%m-%d %H:%M %z %Z", header: "1999-12-31 19:00 -0500 EST 界.txt Page 1" },
]) {
  test(`pr file header respects ${JSON.stringify(env)} and ${format ?? "default date"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/界.txt", new TextEncoder().encode("a\n"));
    await setattrFusePath(fs, "/界.txt", { mtimeNs: 946684800000000000n });
    const values = createCommandArguments(["-l12", "-w40", ...(format === undefined ? [] : ["-D", format]), "界.txt"]);
    let stdout = "", stderr = "";
    const result = await createPrCommand({ clock: () => { throw new Error("file header must use mtime"); } }).execute({
      command: "pr", args: values.args, argumentValues: values, cwd: "/", env,
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: `\n\n${header}${ending}`, stderr: "", exitCode: 0 });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/界.txt")), "a\n");
  });
}

for (const [clock, date] of [
  [Date.UTC(2026, 2, 8, 6, 59), "2026-03-08 01:59 -0500 EST"],
  [Date.UTC(2026, 2, 8, 7), "2026-03-08 03:00 -0400 EDT"],
] as const) {
  test(`pr stdin headers cross the daylight-saving transition: ${date}`, async () => {
    const values = createCommandArguments(["-l12", "-w40", "-D", "%Y-%m-%d %H:%M %z %Z", "-h", "界"]);
    const expected = `\n\n${date}   界   Page 1${ending}`;
    for (const maxOutputBytes of [Buffer.byteLength(expected), Buffer.byteLength(expected) - 1]) {
      let stdout = "", stderr = "", samples = 0;
      const result = await createPrCommand({ clock: () => { samples++; return clock; }, limits: { maxOutputBytes } }).execute({
        command: "pr", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "America/New_York" },
        fs: createMemoryFuseFileSystem(), stdin: toByteSource("a\n"), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(samples, 1);
      if (maxOutputBytes === Buffer.byteLength(expected)) {
        assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: expected, stderr: "", exitCode: 0 });
      } else {
        assert.equal(result.exitCode, 1);
        assert.equal(stderr, "pr: output bytes limit exceeded\n");
        assert.ok(Buffer.byteLength(stdout) <= maxOutputBytes);
      }
    }
  });
}
