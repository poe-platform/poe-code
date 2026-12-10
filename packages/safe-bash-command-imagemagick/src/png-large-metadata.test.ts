import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts";
import { makeChunk } from "../tests/png-chunk.js";
import { createMagickCommand, runConvertCliSync, runIdentifyCli } from "./index.js";

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC", "base64");
const inputs = [
  ...["tEXt", "zTXt", "iTXt", "compressed iTXt"].flatMap(type => [4095, 4096, 4097].map(length => {
    const compressed = type === "zTXt" || type === "compressed iTXt";
    const header = Buffer.from(type === "tEXt" ? "Comment\0" : type === "zTXt" ? "Comment\0\0" : `Comment\0${compressed ? "\x01" : "\0"}\0\0\0`);
    const comment = "ordinary metadata ".repeat(length).slice(0, length - header.length - (compressed ? 11 : 0));
    const payload = Buffer.concat([header, compressed ? deflateSync(comment, { level: 0 }) : Buffer.from(comment)]);
    const chunk = makeChunk(type === "compressed iTXt" ? "iTXt" : type, payload);
    return { name: `${type} (${length} bytes)`, comment, input: new Uint8Array(Buffer.concat([pixel.subarray(0, 33), chunk, pixel.subarray(33)])) };
  })),
  { name: "Photoshop profiles", comment: undefined, input: new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/png-photoshop/native.png", import.meta.url))) }
];

it.each(inputs)("identifies and converts large PNG metadata: $name", async ({ name, input, comment }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", input);
  const files = new Map([["/input.png", input]]);
  const format = name === "Photoshop profiles" ? "%w|%h|%[profiles]" : "%[Comment]";
  const expected = await runIdentifyCli(["-format", format, "/input.png"], files);
  expect(expected.exitCode, expected.stderr).toBe(0);
  if (name !== "Photoshop profiles") expect(expected.stdout).toBe(comment);
  expect(await runIdentifyCli(["-format", format, "/input.png"], { filesystem: fs, cwd: "/" })).toEqual(expected);

  expect(runConvertCliSync(["/input.png", "/buffered.png"], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  let stderr = "";
  const result = await createMagickCommand().execute({
    command: "magick", args: createCommandArguments(["/input.png", "/stored.png"]).args,
    fs:fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const original = decodeImage(input);
  const buffered = decodeImage(files.get("/buffered.png")!);
  for (const output of [files.get("/buffered.png")!, await readFuseFile(fs, "/stored.png")]) {
    const decoded = decodeImage(output);
    expect(decoded.data).toEqual(original.data);
    expect(decoded.xmp).toEqual(original.xmp);
    // Conversion updates Exif resolution fields; both execution paths must agree.
    expect(decoded.exif).toEqual(buffered.exif);
    expect(decoded.exif?.length).toBe(original.exif?.length);
    if (name !== "Photoshop profiles") expect(decoded.properties?.Comment).toBe(comment);
    else expect(decoded.properties?.["Raw profile type 8bim"]).toBe(original.properties?.["Raw profile type 8bim"]);
  }
});
