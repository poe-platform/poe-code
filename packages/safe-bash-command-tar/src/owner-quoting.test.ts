import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/owner-quoting-reference.json" with { type: "json" };

for (const fixture of reference.fixtures) {
  for (const { args, stdout: expected } of fixture.cases) {
    test(`tar keeps ${fixture.name} ownership independent of filename quoting: ${args.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const values = createCommandArguments(args);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createTarCommand().execute({
          command: "tar", args: values.args, argumentValues: values, cwd: "/",
          env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs,
          stdin: toByteSource(gunzipSync(Buffer.from(fixture.archive, "base64"))),
          signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
          stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
        });
        assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() },
          { exitCode: 0, stdout: expected, stderr: "" });
      } finally { await fs.destroy(); }
    });
  }
}
