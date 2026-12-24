import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg 7.0.2 inputs and ordinary outputs; report clocks and build IDs vary.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-report.json.gz", import.meta.url))).toString()) as {
  command: "ffmpeg" | "ffprobe";
  args: string[];
  inputHex: string;
  stdout: string;
  outputHex: string | null;
}[];

for (const fixture of cases) {
  const create = fixture.command === "ffmpeg" ? createFfmpegCommand : createFfprobeCommand;
  test(`bundled ${fixture.command} writes -report to virtual storage and preserves ordinary output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    let stdout = "", stderr = "", reserved = 0, checks = 0;
    const result = await create().execute({
      command: fixture.command, args: fixture.args, fs, cwd: "/",
      env: { FFREPORT: "file=report.log:level=32" }, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, fixture.stdout);
    if (fixture.outputHex !== null) {
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), fixture.outputHex);
    }
    const report = new TextDecoder().decode(await readFuseFile(fs, "/report.log"));
    assert.ok(report.startsWith(`${fixture.command} started on `), report);
    assert.ok(report.includes('Report written to "report.log"\nLog level: 32\nCommand line:\n'), report);
    const commandLine = report.split("Command line:\n")[1]!.split("\n")[0]!;
    const expectedArgs = fixture.args.map(arg => arg === "format=duration" ? '"format=duration"' : arg).join(" ");
    assert.ok(commandLine.endsWith(` ${expectedArgs}`), commandLine);
    assert.ok(report.includes(`${fixture.command} version `), report);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), fixture.inputHex);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });

  test(`bundled ${fixture.command} bounds report writes and honors cancellation`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    let stderr = "", reserved = 0;
    const context = {
      command: fixture.command, args: fixture.args, fs, cwd: "/",
      env: { FFREPORT: "file=report.log:level=32" }, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
    };
    const result = await create({ limits: { maxFileBytes: 64 } }).execute(context);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("file write limit exceeded"), stderr);
    assert.ok((await readFuseFile(fs, "/report.log")).length <= 64);
    assert.equal(reserved, 0);
    await writeFuseFile(fs, "/report.log", new TextEncoder().encode("keep"));
    const reason = new Error("cancel report");
    await assert.rejects(async () => create().execute({ ...context, signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/report.log")), "keep");
  });
}
