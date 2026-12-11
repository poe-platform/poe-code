import { readImageMetadata } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

for (const mode of ["buffered", "retained", "command"]) {
  for (const comment of [Uint8Array.of(99, 97, 102, 233), new TextEncoder().encode("café"), Uint8Array.of(65, 66, 67)]) {
    for (const edit of [[], ["-strip"], ["-set", "comment", "changed"]]) {
      it(`preserves GIF comment bytes ${comment} (${mode}, ${edit.join(" ")})`, async () => {
        const fixture = readFileSync(new URL("./fixtures/gif-comment-source.gif", import.meta.url));
        const offset = 13 + ((fixture[10]! & 128) ? 3 * (1 << ((fixture[10]! & 7) + 1)) : 0);
        const extension = Uint8Array.of(33, 254, comment.length, ...comment, 0);
        const bytes = new Uint8Array(fixture.length + extension.length);
        bytes.set(fixture.subarray(0, offset));
        bytes.set(extension, offset);
        bytes.set(fixture.subarray(offset), offset + extension.length);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.gif", bytes);
        const files = new Map([["in.gif", bytes]]);
        const args = ["in.gif", ...edit, "out.gif"];
        const result = mode === "command" ? await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async () => {} }
        }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = mode === "buffered" ? files.get("out.gif")! : await readFuseFile(fs, "/out.gif");
        const actual = Buffer.concat(Array.from({ length: readImageMetadata(output).pages ?? 1 }, (_, page) => Buffer.concat([readImageMetadata(output, { page }).gifCommentBytes ?? new Uint8Array(), Buffer.from(";")])));
        const expected = edit[0] === "-strip" ? Buffer.from(";;") : edit.length ? Buffer.from("changed;changed;") : Buffer.concat([comment, Buffer.from(";;")]);
        expect(actual).toEqual(expected);
      });
    }
  }
}
