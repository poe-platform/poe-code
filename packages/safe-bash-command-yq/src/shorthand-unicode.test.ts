import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import {mikeUsage, mikeEvalHelp, mikeAllHelp} from "./arguments.js";

for (const character of ["😀", "𐐀", "é"]) {
  for (const prefix of ["-", "-n", "-ne"]) {
    for (const mode of ["", "eval", "eval-all"]) {
      test(`yq preserves shorthand ${mode} ${prefix}${character}`, async () => {
        const argument = `${prefix}${character}x`;
        let stdout = "", stderr = "";
        const result = await createYqCommand().execute({
          command: "yq", ...createCommandArguments(mode ? [mode, argument] : [argument]),
          cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
        });
        const help = mode === "eval" ? mikeEvalHelp : mikeAllHelp;
        const usage = mode ? help.slice(help.indexOf("Usage:")) + "\n" : mikeUsage;
        assert.deepEqual([result.exitCode, stdout, stderr], [1, "", `Error: unknown shorthand flag: '${character}' in ${argument}\n${usage}`]);
      });
    }
  }
}
