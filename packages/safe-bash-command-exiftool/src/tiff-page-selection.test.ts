import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import recordings from "./fixtures/tiff-page-selection.json" with { type: "json" };

// Native ExifTool 13.59 prefers later Artist/Copyright but first-page image tags.
for (const fixture of recordings.fixtures) {
  for (const query of recordings.queries) {
    for (const byteReads of [false, true]) {
      test(`TIFF page selection ${fixture.name}, ${byteReads ? "byte" : "whole"} reads: ${query.args.join(" ")}`, async () => {
        const input = new Uint8Array(Buffer.from(fixture.input, "base64"));
        const original = input.slice();
        const stdout = query.stdout[fixture.name.endsWith("forward") ? "forward" : "reverse"];
        const fs = createMemoryFuseFileSystem();
        let actual = "", stderr = "";
        try {
          await writeFuseFile(fs, "/in.tif", input);
          const read = fs.read.bind(fs);
          if (byteReads) fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, 1), options);
          const result = await createExiftoolCommand().execute({
            command: "exiftool", args: query.args, fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { actual += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout: actual, stderr }, { exitCode: query.exitCode, stdout, stderr: query.stderr });
          assert.deepEqual(input, original);
        } finally {
          assert.deepEqual(await readFuseFile(fs, "/in.tif"), original);
          assert.equal((await readFuseDirectory(fs, "/")).length, 1);
          await fs.destroy();
        }
      });
    }
  }
}
