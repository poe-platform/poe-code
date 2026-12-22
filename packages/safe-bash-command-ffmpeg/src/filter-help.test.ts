import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegCommandsOptions } from "./index.js";

async function run(args: string[], options: FfmpegCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  let stderr = "";
  try {
    const result = await createFfmpegCommand(options).execute({
      args, command: "ffmpeg", cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally {
    await fs.destroy();
  }
}

for (const sync of [true, false]) {
  it(`lists decimate once with dynamic inputs (${sync ? "sync" : "command"})`, async () => {
    const args = ["-hide_banner", "-filters"];
    let stdout: string;
    if (sync) stdout = evalSyncFfmpeg(args)!;
    else {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      stdout = result.stdout;
    }
    assert.deepEqual(stdout.split("\n").filter(line => line.trimStart().startsWith("decimate ")),
      ["  decimate           N->V"]);
  });
}

// Recorded FFmpeg 7.0.2 result with its banner disabled: successful diagnostic,
// one stdout line, and no stderr (unlike executing an unknown filter).
for (const flag of ["-h", "-?", "-help", "--help"]) {
  for (const sync of [true, false]) {
    it(`reports an unknown filter for ${flag} (${sync ? "sync" : "command"})`, async () => {
      const args = ["-hide_banner", flag, "filter=absent_filter"];
      const stdout = "Unknown filter 'absent_filter'.\n";
      if (sync) assert.equal(evalSyncFfmpeg(args), stdout);
      else assert.deepEqual(await run(args), { exitCode: 0, stdout, stderr: "" });
    });
  }
}

for (const name of ["", "Absent_É'filter=other", "scale_missing", "ATEMPO"]) {
  it(`preserves the exact unknown filter name ${JSON.stringify(name)}`, async () => {
    const args = ["-hide_banner", "-h", `filter=${name}`];
    const stdout = `Unknown filter '${name}'.\n`;
    assert.equal(evalSyncFfmpeg(args), stdout);
    assert.deepEqual(await run(args), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const target of [undefined, "filter=scale", "filter=volume"]) {
  it(`retains existing general help for ${target ?? "plain -h"}`, async () => {
    const args = ["-h", ...(target === undefined ? [] : [target])];
    const stdout = "Hyper fast Audio and Video encoder (safe-bash pure-AST engine)\nusage: ffmpeg [options] [[infile options] -i infile]... {[outfile options] outfile}...\n";
    assert.equal(evalSyncFfmpeg(args), stdout);
    assert.deepEqual(await run(args), { exitCode: 0, stdout, stderr: "" });
  });
}

it("checks unknown-filter UTF-8 output limits before writing", async () => {
  const args = ["-hide_banner", "-h", "filter=absent_é"];
  const stdout = "Unknown filter 'absent_é'.\n";
  const maxOutputBytes = new TextEncoder().encode(stdout).byteLength;
  assert.deepEqual(await run(args, { limits: { maxOutputBytes } }), { exitCode: 0, stdout, stderr: "" });
  const limited = await run(args, { limits: { maxOutputBytes: maxOutputBytes - 1 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("maxOutputBytes"), limited.stderr);
});
