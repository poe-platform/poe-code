import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { mmdcCommands } from "../../src/commands/mmdc/index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const source = encoder.encode("flowchart LR\nA[Start] --> B[Done]\n");
const config = encoder.encode('{"theme":"dark"}');

for (const format of ["svg", "png"]) {
  test(`mmdc enforces the shell input budget before replacing ${format} output`, async () => {
    for (const input of ["/input.mmd", "-"]) {
      for (const withConfig of [false, true]) {
        const total = source.byteLength + (withConfig ? config.byteLength : 0);
        for (const maxInputBytes of [total - 1, total]) {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.mmd", source);
          await writeFuseFile(fs, "/config.json", config);
          await writeFuseFile(fs, `/out.${format}`, encoder.encode("SAVED"));
          const shell = new Shell({ fs, limits: { maxInputBytes } }).use(mmdcCommands());
          try {
            const execution = shell.exec(
              `mmdc -i ${input} -o /out.${format} -w 160 -H 100${withConfig ? " -c /config.json" : ""}`,
              { stdin: source }
            );
            if (maxInputBytes < total) {
              await assert.rejects(execution, { name: "ShellLimitError", limit: "maxInputBytes" });
              assert.equal(decoder.decode(await readFuseFile(fs, `/out.${format}`)), "SAVED");
            } else {
              const result = await execution;
              const output = await readFuseFile(fs, `/out.${format}`);
              assert.equal(result.exitCode, 0, result.stderr);
              if (format === "svg") assert.ok(decoder.decode(output).startsWith("<svg"));
              else assert.deepEqual([...output.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
            }
          } finally {
            await shell.dispose();
          }
        }
      }
    }
  });
}
