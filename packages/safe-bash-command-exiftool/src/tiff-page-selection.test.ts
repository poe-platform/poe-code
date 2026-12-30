import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import artistRecordings from "./fixtures/tiff-page-selection.json" with { type: "json" };
import softwareRecordings from "./fixtures/tiff-software-date-selection.json" with { type: "json" };

// Native ExifTool 13.59 prefers later descriptive metadata but first-page image tags.
for (const recordings of [artistRecordings, ...softwareRecordings]) for (const fixture of recordings.fixtures) {
  // These ASCII tags have identical printed and numeric values.
  const plain = recordings.queries.find(query => query.args.includes("-s3") && query.args.includes("-Software"));
  const numericQueries = plain ? [["-n", "-Software", "-ModifyDate"], ["-Software#", "-ModifyDate#"]].map(args => ({
    args: ["-s3", ...args, "in.tif"], exitCode: 0, stderr: "",
    stdout: {
      forward: plain.stdout.forward.split("\n").slice(0, 2).join("\n") + "\n",
      reverse: plain.stdout.reverse.split("\n").slice(0, 2).join("\n") + "\n",
    },
  })) : [];
  for (const query of [...recordings.queries, ...numericQueries]) {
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
