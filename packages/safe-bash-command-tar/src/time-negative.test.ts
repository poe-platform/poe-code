import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/time-negative-reference.json" with { type: "json" };

for (const fixture of reference.cases) for (const chunkSize of [1, 65536]) for (const route of ["file", "stdin"]) {
  test(`tar lists ${fixture.stamp} like GNU tar, ${route}, ${chunkSize}-byte chunks`, async () => {
    const fs = createMemoryFuseFileSystem();
    const archive = gunzipSync(Buffer.from(fixture.archive, "base64"));
    const command = createTarCommand();
    try {
      await writeFuseFile(fs, "/input.tar", archive);
      for (const listing of fixture.listings) for (const utc of [false, true]) {
        const values = createCommandArguments(["-tvf", route === "file" ? "input.tar" : "-",
          ...(listing.fullTime ? ["--full-time"] : []), ...(utc ? ["--utc"] : [])]);
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "tar", args: values.args, argumentValues: values, cwd: "/",
          env: { LC_ALL: "C", TZ: listing.tz },
          fs: { ...fs, read(ino, fh, offset, length, options) { return fs.read(ino, fh, offset, Math.min(length, chunkSize), options); } },
          stdin: (async function* () {
            for (let offset = 0; offset < archive.length; offset += chunkSize) yield archive.subarray(offset, offset + chunkSize);
          })(),
          signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        const expected = utc ? fixture.listings.find(value => value.tz === "UTC" && value.fullTime === listing.fullTime)! : listing;
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected.stdout, stderr: "" }, `${listing.tz}, fullTime=${listing.fullTime}, utc=${utc}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.tar")), archive);
    } finally { await fs.destroy(); }
  });
}
