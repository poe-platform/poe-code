import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTacCommand } from "./index.js";

// Recorded GNU coreutils tac 9.4 results. Outputs can contain UTF-8 fragments;
// decoding the output would hide the byte ordering this regression exercises.
const cases: { inputHex: string; separator: string; regex: boolean; locale: string; outputHex: string; beforeHex: string }[] =
  JSON.parse(readFileSync(new URL("./fixtures/empty-utf8.json", import.meta.url), "utf8"));

for (const fixture of cases) {
  for (const before of [false, true]) {
    for (const source of [1, 7, "file"] as const) {
      test(`tac empty UTF-8 ${JSON.stringify(fixture)} before=${before} source=${source}`, async () => {
        const input = Buffer.from(fixture.inputHex, "hex");
        const fs = createMemoryFuseFileSystem();
        if (source === "file") await writeFuseFile(fs, "/input", input);
        const values = createCommandArguments([
          ...(fixture.regex ? ["-r"] : []), ...(before ? ["-b"] : []), "-s", fixture.separator,
          ...(source === "file" ? ["/input"] : []),
        ]);
        const output: Uint8Array[] = [];
        let stderr = "";
        const result = await createTacCommand().execute({
          command: "tac", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: fixture.locale }, fs,
          signal: new AbortController().signal,
          stdin: source === "file" ? toByteSource("") : (async function* () {
            const reused = new Uint8Array(source);
            for (let offset = 0; offset < input.length; offset += source) {
              reused.fill(0);
              const chunk = input.subarray(offset, offset + source);
              reused.set(chunk);
              yield reused.subarray(0, chunk.length);
            }
          })(),
          stdout: { async write(bytes) { output.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stderr, outputHex: Buffer.concat(output).toString("hex") }, {
          exitCode: 0, stderr: "", outputHex: before ? fixture.beforeHex : fixture.outputHex,
        });
      });
    }
  }
}
