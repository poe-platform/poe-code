import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/time-width-reference.json" with { type: "json" };

for (const fixture of reference.fixtures) {
  for (const chunkSize of [1, 1024]) {
    test(`tar retains ${fixture.name} timestamp widths with ${chunkSize}-byte input chunks`, async () => {
      const fs = createMemoryFuseFileSystem();
      const command = createTarCommand();
      const archive = gunzipSync(Buffer.from(fixture.archive, "base64"));
      const firstMemberEnd = archive[156] === 120 ? 2048 : 1024;
      try {
        // Reuse the command so ordinary, selected and excluded listings also check width reset.
        for (const { args, stdout: expected } of [...fixture.cases, ...fixture.cases]) {
          const values = createCommandArguments(args);
          let stdout = "", stderr = "";
          const result = await command.execute({
            command: "tar", args: values.args, argumentValues: values, cwd: "/",
            env: { LC_ALL: "C", TZ: "UTC" }, fs,
            stdin: (async function* () {
              for (let offset = 0; offset < archive.length; offset += chunkSize) {
                // The first row must be written before the next member is available.
                if (offset === firstMemberEnd && args.length === 3) {
                  assert.equal(stdout, expected.slice(0, expected.indexOf("\n") + 1));
                }
                yield archive.subarray(offset, offset + chunkSize);
              }
            })(),
            signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" }, args.join(" "));
        }
      } finally { await fs.destroy(); }
    });
  }
}
