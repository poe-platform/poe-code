import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/owner-width-reference.json" with { type: "json" };

for (const fixture of reference.fixtures) {
  test(`tar retains ${fixture.name} owner widths only across displayed rows of one invocation`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createTarCommand();
    const archive = gunzipSync(Buffer.from(fixture.archive, "base64"));
    const selected = fixture.cases.find(({ args }) => args.includes("second"))!;
    try {
      // Reuse the command: numeric/selected listings must not inherit the full listing's width.
      for (const { args, stdout: expected } of [...fixture.cases,
        { args: ["-tvf", "-", "--exclude=first"], stdout: selected.stdout },
        ...fixture.cases]) {
        const values = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "tar", args: values.args, argumentValues: values, cwd: "/",
          env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs,
          stdin: (async function* () {
            yield archive.subarray(0, 1024);
            // The first row must be written before the next member is available.
            if (args.length === 2) assert.equal(stdout, expected.slice(0, expected.indexOf("\n") + 1));
            yield archive.subarray(1024);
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
