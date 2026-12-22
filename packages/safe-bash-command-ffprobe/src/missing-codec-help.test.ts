import { expect, it } from "vitest";
import { allMediaAsts, mp4Ast } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

async function run(args: string[], maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
      command: "ffprobe", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded FFmpeg 7.0.2 diagnostics: stdout includes LF, stderr is empty, status is 0.
for (const flag of ["-h", "-?", "-help", "--help"]) {
  for (const target of ["encoder", "decoder"]) {
    it(`reports absent ${target} names with ${flag}`, async () => {
      for (const name of ["absent_local", "missing_test"]) {
        const args = ["-hide_banner", flag, `${target}=${name}`];
        const stdout = `Codec '${name}' is not recognized by FFmpeg.\n`;
        expect(evalSyncFfprobe(undefined, args)).toBe(stdout);
        expect(await run(args)).toEqual({ exitCode: 0, stdout, stderr: "" });
      }
    });
  }
  it(`preserves bare ${flag}`, async () => {
    const args = ["-hide_banner", flag];
    const stdout = "Multimedia stream analyzer (safe-bash pure-AST engine)\nusage: ffprobe [options] input_file\n";
    expect(evalSyncFfprobe(undefined, args)).toBe(stdout);
    expect(await run(args)).toEqual({ exitCode: 0, stdout, stderr: "" });
  });
}

it("looks up implementations in the registered encoding and decoding capabilities", () => {
  const plugins = allMediaAsts();
  for (const target of ["encoder", "decoder"]) {
    for (const name of ["", "constructor", "MISSING_é'=name"]) {
      expect(formatIntrospectionOutput("-h", plugins, "ffprobe", `${target}=${name}`))
        .toBe(`Codec '${name}' is not recognized by FFmpeg.\n`);
    }
    const disabled = { ...mp4Ast(), canMux: false, canDemux: false };
    expect(formatIntrospectionOutput("-h", [disabled], "ffprobe", `${target}=h264`))
      .toBe("Codec 'h264' is not recognized by FFmpeg.\n");
    for (const name of ["h264", "pcm_s16le"]) {
      expect(formatIntrospectionOutput("-h", plugins, "ffprobe", `${target}=${name}`))
        .not.toContain("is not recognized");
    }
  }
  expect(formatIntrospectionOutput("-h", plugins, "ffprobe", "decoder=libx264"))
    .toBe("Codec 'libx264' is not recognized by FFmpeg.\n");
  expect(formatIntrospectionOutput("-h", plugins, "ffprobe", "encoder=apng"))
    .toBe("Codec 'apng' is not recognized by FFmpeg.\n");
  expect(formatIntrospectionOutput("-h", plugins, "ffprobe", "decoder=apng"))
    .not.toContain("is not recognized");
});

it("checks missing-codec UTF-8 output limits before writing", async () => {
  const args = ["-h", "decoder=absent_é"];
  const stdout = "Codec 'absent_é' is not recognized by FFmpeg.\n";
  const length = Buffer.byteLength(stdout);
  expect(await run(args, length)).toEqual({ exitCode: 0, stdout, stderr: "" });
  const limited = await run(args, length - 1);
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("maxOutputBytes");
});
