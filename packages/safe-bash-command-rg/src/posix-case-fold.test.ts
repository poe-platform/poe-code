import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded with ripgrep 16.0.0; POSIX membership stays ASCII under Unicode folding.
const input = "K K k ſ S s É é 1 _";

for (const [name, sensitive, folded, asciiOnly] of [
  ["lower", ["k\ns\n", "K K \n ſ S \n É é 1 _\n"], ["K\nK\nk\nſ\nS\ns\n", " \n \n \n \n \n É é 1 _\n"], ["K\nk\nS\ns\n", "K \n \n ſ \n \n É é 1 _\n"]],
  ["upper", ["K\nS\n", "K \n k ſ \n s É é 1 _\n"], ["K\nK\nk\nſ\nS\ns\n", " \n \n \n \n \n É é 1 _\n"], ["K\nk\nS\ns\n", "K \n \n ſ \n \n É é 1 _\n"]],
  ["alpha", ["K\nk\nS\ns\n", "K \n \n ſ \n \n É é 1 _\n"], ["K\nK\nk\nſ\nS\ns\n", " \n \n \n \n \n É é 1 _\n"], ["K\nk\nS\ns\n", "K \n \n ſ \n \n É é 1 _\n"]],
  ["alnum", ["K\nk\nS\ns\n1\n", "K \n \n ſ \n \n É é \n _\n"], ["K\nK\nk\nſ\nS\ns\n1\n", " \n \n \n \n \n É é \n _\n"], ["K\nk\nS\ns\n1\n", "K \n \n ſ \n \n É é \n _\n"]],
  ["ascii", [" K k \n S s \n \n 1 _\n", "K\nſ\nÉ\né\n"], ["K K k ſ S s \n \n 1 _\n", "É\né\n"], [" K k \n S s \n \n 1 _\n", "K\nſ\nÉ\né\n"]],
  ["graph", ["K\nk\nS\ns\n1\n_\n", "K \n \n ſ \n \n É é \n \n"], ["K\nK\nk\nſ\nS\ns\n1\n_\n", " \n \n \n \n \n É é \n \n"], ["K\nk\nS\ns\n1\n_\n", "K \n \n ſ \n \n É é \n \n"]],
  ["print", [" K k \n S s \n \n 1 _\n", "K\nſ\nÉ\né\n"], ["K K k ſ S s \n \n 1 _\n", "É\né\n"], [" K k \n S s \n \n 1 _\n", "K\nſ\nÉ\né\n"]],
  ["word", ["K\nk\nS\ns\n1\n_\n", "K \n \n ſ \n \n É é \n \n"], ["K\nK\nk\nſ\nS\ns\n1\n_\n", " \n \n \n \n \n É é \n \n"], ["K\nk\nS\ns\n1\n_\n", "K \n \n ſ \n \n É é \n \n"]],
  ["digit", ["1\n", "K K k ſ S s É é \n _\n"], ["1\n", "K K k ſ S s É é \n _\n"], ["1\n", "K K k ſ S s É é \n _\n"]],
  ["xdigit", ["1\n", "K K k ſ S s É é \n _\n"], ["1\n", "K K k ſ S s É é \n _\n"], ["1\n", "K K k ſ S s É é \n _\n"]],
] as const) {
  for (const [mode, prefix, expected] of [
    ["sensitive", "", sensitive],
    ["insensitive", "", folded],
    ["inline", "(?i)", folded],
    ["ascii-only", "(?i-u)", asciiOnly],
  ] as const) {
    for (const negated of [false, true]) {
      const pattern = `${prefix}[${negated ? "^" : ""}[:${name}:]]+`;
      test(`rg POSIX ${name} ${mode} negated=${negated}`, async () => {
        const values = createCommandArguments(["-a", "-o", ...(mode === "insensitive" ? ["-i"] : []), pattern, "-"]);
        let stdout = "", stderr = "";
        const result = await createRgCommand().execute({
          command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
          fs: createMemoryFuseFileSystem(), stdin: toByteSource(input + "\n"),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal,
        });
        const output = expected[negated ? 1 : 0];
        assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: output, stderr: "", exitCode: output ? 0 : 1 });
      });
    }
  }
}
