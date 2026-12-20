import { expect, it, onTestFinished } from "vitest";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/wav-max-size-expression.json" with { type: "json" };

const bytes = Buffer.from(fixture.inputHex, "hex");
const expected = JSON.parse(Buffer.from(fixture.outputHex, "hex").toString());

async function probe(value = "2*256", limits: MediaResourceLimits = fixture.limits, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", bytes);
  const args = [...fixture.args];
  args[args.indexOf("-max_size") + 1] = value;
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal,
    stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { ...result, stdout, stderr };
}

it.each(["2*256", "512", "(2+2)*128", "1024/2", "1024-512", " -(-512) ", "5.12e2", "1e+3-488", "0x200", "1Ki/2", "1K-488", "2+255*2", "2048/2/2"])(
  "matches recorded WAV packets for -max_size %s", async value => {
    const result = await probe(value);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual(expected);
  }
);

it("shares arithmetic parsing with synchronous probing", () => {
  expect(JSON.parse(evalSyncFfprobe(undefined, fixture.args, () => bytes)!)).toEqual(expected);
});

it.each([
  "", " ", "invalid", "2*", "*256", "2 256", "2(256)", "(512", "512)", "512junk",
  "1/0", "0/0", "1e999", "512/0*0", "2-3", "3/2", "2147483647+1",
  "(".repeat(33) + "512" + ")".repeat(33), "-".repeat(33) + "512",
  "512" + "+0".repeat(129), " ".repeat(1024) + "512"
])("rejects malformed, out-of-range or excessive -max_size %j", async value => {
  const result = await probe(value);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("-max_size requires an integer from 0 to 2147483647");
});

it("preserves cancellation and media budgets for arithmetic sizes", async () => {
  for (const [limit, value] of Object.entries({ maxInputBytes: bytes.length - 1, maxOutputBytes: 1, maxMemoryBytes: 1 })) {
    const result = await probe("2*256", { ...fixture.limits, [limit]: value });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(limit);
    expect(result.stdout).toBe("");
  }
  await expect(probe("2*256", { maxCpuMs: -1 })).rejects.toThrow("maxCpuMs");
  await expect(probe("2*256", fixture.limits, AbortSignal.abort(new Error("cancelled probe")))).rejects.toThrow("cancelled probe");
});
