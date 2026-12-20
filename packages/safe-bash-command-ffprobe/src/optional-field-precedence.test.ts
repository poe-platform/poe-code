import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/optional-field-precedence.json" with { type: "json" };

const bytes = Buffer.from(fixture.inputHex, "hex");

for (const explicit of [false, true]) for (const recorded of fixture.cases) {
  const args = [...(explicit ? ["-f", "wav"] : []), ...recorded.args];
  const expected = recorded.stdout;
  it(`preserves explicit optional fields: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("must read the mounted file"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toBe(expected);
    expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe(expected);
  });
}

for (const writer of ["json", "csv"]) for (const [modes, show] of [
  [["auto", "1"], true],
  [["always", "never"], false],
  [["never", "always"], true],
  [["never", "auto", "1"], true]
] as const) {
  it(`allows named modes to override earlier modes: ${modes.join(" → ")}, ${writer}`, () => {
    const args = [...modes.flatMap(mode => ["-show_optional_fields", mode]),
      "-show_entries", "stream=index,nb_frames", "-of", writer, "-"];
    const output = evalSyncFfprobe(bytes, args)!;
    if (writer === "json") {
      expect(JSON.parse(output).streams).toEqual([show ? { index: 0, nb_frames: "N/A" } : { index: 0 }]);
    } else expect(output).toBe(show ? "stream,0,N/A\n" : "stream,0\n");
  });
}
