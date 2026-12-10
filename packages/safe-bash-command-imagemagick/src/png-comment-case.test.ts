import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { readImageMetadata } from "@poe-code/image-ast";
import { makeChunk } from "../tests/png-chunk.js";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// vcl/qa/cppunit/graphicfilter/data/png/pass/black.png (original GIMP output).
const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAIAAAADnC86AAAAAXNSR0IArs4c6QAAAAlwSFlzAAALEwAACxMBAJqcGAAAAAd0SU1FB9wEEQsoB3thNCYAAAAZdEVYdENvbW1lbnQAQ3JlYXRlZCB3aXRoIEdJTVBXgQ4XAAAAHElEQVRYw+3BAQ0AAADCoPdPbQ43oAAAAADg3wAS6AABpoziywAAAABJRU5ErkJggg==", "base64");
const comment = "Created with GIMP";
const magick = process.env.IMAGEMAGICK_TEST_BINARY ?? "magick";
const variants = [
  { name: "original tEXt", bytes: original },
  ...["tEXt", "zTXt"].flatMap(type => ["comment", "Comment"].map(key => {
    const start = original.indexOf("tEXt") - 4;
    const end = start + original.readUInt32BE(start) + 12;
    const payload = Buffer.concat([Buffer.from(key + "\0"), type === "zTXt" ? Buffer.concat([Buffer.of(0), deflateSync(comment)]) : Buffer.from(comment)]);
    return { name: `${key} ${type}`, bytes: Buffer.concat([original.subarray(0, start), makeChunk(type, payload), original.subarray(end)]) };
  }))
];

it("pins the unchanged source image", () => {
  expect(createHash("sha256").update(original).digest("hex")).toBe("e2c63ca8b353d95ad77e4f144dba5a803af29c73b40cf5bdb3de006c114a7ec3");
});

for (const mode of ["sync", "async", "retained", "command"]) {
  for (const { name, bytes } of variants) {
    it(`preserves ${name} comments through ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/in.png", bytes);
      const files = new Map<string, Uint8Array>([["/in.png", new Uint8Array(bytes)]]);
      const run = async (args: string[]) => {
        if (mode === "sync") return runMagickCliSync(args, files);
        if (mode !== "command") return runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        let stdout = "", stderr = "";
        const result = await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async value => { stdout += new TextDecoder().decode(value); } }, stderr: { write: async value => { stderr += new TextDecoder().decode(value); } }
        });
        return { ...result, stdout, stderr };
      };
      expect(await run(["identify", "-format", "%c|%[comment]", "/in.png"]))
        .toEqual({ exitCode: 0, stdout: `${comment}|${comment}`, stderr: "" });
      for (const { edits, expected } of [
        { edits: [], expected: comment },
        { edits: ["-set", "comment", "Explicit 614"], expected: "Explicit 614" },
        { edits: ["-set", "CoMmEnT", "mixed"], expected: "mixed" },
        { edits: ["+set", "comment"], expected: "" },
        { edits: ["-strip"], expected: "" }
      ]) {
        for (const format of ["gif", "tiff", "png"]) {
          const output = `/out.${format}`;
          expect(await run(["/in.png", ...edits, output])).toEqual({ exitCode: 0, stdout: "", stderr: "" });
          const data = mode === "retained" || mode === "command" ? await readFuseFile(fs, output) : files.get(output)!;
          const native = spawnSync(magick, ["-", "-format", "%c", "info:"], { input: data });
          expect(native.status).toBe(0);
          expect(native.stdout.toString()).toBe(expected);
          const pixels = spawnSync(magick, ["-", "-depth", "8", "rgb:-"], { input: data });
          expect(pixels.status).toBe(0);
          expect(pixels.stdout).toEqual(Buffer.alloc(40 * 40 * 3));
          if (format !== "gif" && edits.length === 0) {
            expect(readImageMetadata(data).density).toBeCloseTo(readImageMetadata(bytes).density!, 1);
            if (format === "png") expect(readImageMetadata(data).properties).toMatchObject(Object.fromEntries(Object.entries(readImageMetadata(bytes).properties!).filter(([key]) => key.toLowerCase() === "comment")));
          }
        }
      }
      expect(Buffer.from(await readFuseFile(fs, "/in.png"))).toEqual(bytes);
      expect(Buffer.from(files.get("/in.png")!)).toEqual(bytes);
    });
  }
}
