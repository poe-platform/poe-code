import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

// Recorded SVGO 4.0.0 output. Runtime reuse is checked without wall-time assertions.
test("bundled svgo reuses one optimizer module across four independent inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const inputs = ["0.svg", "1.svg", "2.svg", "3.svg"];
  let live = 0, reservations = 0, releases = 0;
  try {
    await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(`
      let runs = 0;
      export default { plugins: ["preset-default", {
        name: "sequence", fn() {
          const run = ++runs;
          return { element: { enter(node) {
            if (node.name === "svg") node.attributes["data-run"] = String(run);
          } } };
        }
      }] };
    `));
    for (const input of inputs) await writeFuseFile(fs, "/" + input,
      new TextEncoder().encode('<svg><!-- remove --><circle r="4"/></svg>'));
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo", args: createCommandArguments(["-q", ...inputs]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      memoryBudget: { reserve(bytes) {
        reservations++;
        live += bytes;
        return () => { releases++; live -= bytes; };
      } }
    }), { exitCode: 0 });
    for (const [index, input] of inputs.entries()) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/" + input)),
      `<svg data-run="${index + 1}"><circle r="4"/></svg>`);
    assert.equal(releases, reservations);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});
