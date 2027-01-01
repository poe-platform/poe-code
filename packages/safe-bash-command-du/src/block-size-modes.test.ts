import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { evalSyncDu } from "./index.js";
import { run } from "./test-helpers.js";

const sizes = [0, 17, 1025, 16385];
const paths = sizes.map(size => `/file-${size}`);
// Recorded GNU du 9.4 outputs for every nonempty prefix, including full names.
const modes = [
  ["human-readable", ["0", "17", "1.1K", "17K"]],
  ["si", ["0", "17", "1.1k", "17k"]],
] as const;
const invalid = ["", "human-readablex", "sii", "unknown", "Human-readable", "SI"];

for (const [mode, counts] of [...modes, ...invalid.map(value => [value, undefined] as const)]) {
  const values = counts ? Array.from({ length: mode.length }, (_, index) => mode.slice(0, index + 1)) : [mode];
  for (const value of values) {
    test(`block-size mode ${JSON.stringify(value)} across option and environment routes`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const [index, path] of paths.entries()) await writeFuseFile(fs, path, new Uint8Array(sizes[index]!));
        for (const route of ["short", "long", "DU_BLOCK_SIZE", "BLOCK_SIZE", "BLOCKSIZE"]) {
          const environment = route !== "short" && route !== "long";
          const env = { LC_ALL: "C", ...(environment ? { [route]: value } : {}) };
          const args = ["--apparent-size", ...(environment ? [] : route === "short" ? ["-B", value] : [`--block-size=${value}`]), ...paths];
          const expected = counts ?? ["0", "1", "2", "17"];
          const stdout = paths.map((path, index) => `${expected[index]}\t${path}\n`).join("");
          for (const commandArgs of [undefined, createCommandArguments(args.map(arg => shellValueFromBytes(Buffer.from(arg))))]) {
            const result = await run(commandArgs?.args ?? args, {}, { fs, env, ...(commandArgs ? { argumentValues: commandArgs } : {}) });
            if (counts || environment) assert.deepEqual(result, { exitCode: 0, stdout, stderr: "" }, route);
            else {
              assert.equal(result.exitCode, 1, route);
              assert.equal(result.stdout, "", route);
              assert.match(result.stderr, /invalid block size/u);
            }
          }
          assert.equal(evalSyncDu(args, "/", env, path => {
            assert.ok(counts || environment, "invalid CLI modes must defer before inspecting files");
            const index = paths.indexOf(path);
            return index < 0 ? undefined : { type: "file", size: sizes[index]! };
          }), counts || environment ? stdout : undefined, route);
        }
      } finally { await fs.destroy(); }
    });
  }
}
