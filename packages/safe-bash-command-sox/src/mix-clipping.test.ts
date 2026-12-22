import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./mix-clipping-reference.json" with { type: "json" };

for (const mode of ["mix", "mix-power"]) {
  it.each(reference.cases)(`${mode} clips each input addition: $name`, async fixture => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-D", "--combine", mode];
    for (const [index, input] of fixture.inputs.entries()) {
      const name = index === 0 ? "-" : `/in${index}.raw`;
      if (index) await writeFuseFile(fs, name, Buffer.from(input, "hex"));
      args.push("-v", "1", "-t", "raw", "-L", "-e", "signed-integer", "-b", "32",
        "-r", "8000", "-c", String(fixture.channels[index]), name);
    }
    args.push("-t", "raw", "-L", "-e", "signed-integer", "-b", "32", "-");
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { yield Buffer.from(fixture.inputs[0]!, "hex"); })(),
      stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
      stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
    } satisfies CommandContext);
    expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
    expect(Buffer.concat(stdout).toString("hex")).toBe(fixture.output);
    expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
  });
}
