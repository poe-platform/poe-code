import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded ripgrep 16.0.0 output. --text selects the shared search VM.
for (const fixed of [false, true]) {
  for (const [flags, patterns, expected] of [
    [["-S"], ["foo", "BAR"], "foo\nBAR\n"],
    [["-S"], ["BAR", "foo"], "foo\nBAR\n"],
    [["-S"], ["é", "BAR"], "BAR\né\n"],
    [["-S"], ["foo", "É"], "foo\nÉ\n"],
    [["-S"], ["foo", "bar"], "FOO\nfoo\nBAR\nbar\n"],
    [["-S"], ["FOO", "BAR"], "FOO\nBAR\n"],
    [["-S", "-s"], ["foo", "BAR"], "foo\nBAR\n"],
    [["-S", "-i"], ["foo", "BAR"], "FOO\nfoo\nBAR\nbar\n"],
  ] as const) {
    test(`combined smart case: fixed=${fixed}, ${flags.join(" ")}, ${patterns.join(" | ")}`, async () => {
      const values = createCommandArguments(["-a", "-o", ...flags, ...(fixed ? ["-F"] : []), ...patterns.flatMap(pattern => ["-e", pattern]), "-"]);
      let stdout = "", stderr = "";
      const result = await createRgCommand().execute({
        command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource("FOO\nfoo\nBAR\nbar\nÉ\né\n"),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: expected, stderr: "", exitCode: 0 });
    });
  }
}
