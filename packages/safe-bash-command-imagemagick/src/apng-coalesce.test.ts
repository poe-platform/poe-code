import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { makeChunk } from "../tests/png-chunk.js";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow Tests/images/blend_transparency.png at 9990410f002fe8e8667511e53f7454d71cb8fbda.
const fixture = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAABnRSTlMAAAD/AADQPjN8AAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAAD6AABqMuC1gAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAABpmY1RMAAAAAQAAAAEAAAABAAAAAAAAAAAAAAPoAAEzuGgCAAAAEGZkQVQAAAACeJxjYPjPAAACAgEAGz+uYAAAAABJRU5ErkJggg==";

for (const mode of ["sync", "buffered", "retained", "command"] as const)
for (const variant of ["over", "source", "opaque", "background", "previous"] as const)
it(`preserves APNG ${variant} display frames and timing after coalescing (${mode})`, async () => {
  const input = Buffer.from(fixture, "base64");
  let frame = 0;
  for (let offset = 8; offset < input.length;) {
    const length = input.readUInt32BE(offset), type = input.toString("ascii", offset + 4, offset + 8);
    const data = input.subarray(offset + 8, offset + 8 + length);
    if (type === "fcTL") {
      data.writeUInt16BE(frame === 0 ? 200 : 400, 20);
      if (frame === 0 && variant === "background") data[24] = 1;
      if (frame === 0 && variant === "previous") data[24] = 2;
      if (frame === 1 && variant === "source") data[25] = 0;
      frame++;
    }
    if (type === "tRNS" && variant === "opaque") { data[3] = 0; data[5] = 255; }
    input.set(makeChunk(type, data), offset);
    offset += length + 12;
  }
  const files = new Map<string, Uint8Array>([["input.png", input]]), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", input);
  const argv = ["APNG:input.png", "-coalesce", "-depth", "8", "-write", "out.gif", "out-%d.png"];
  const args = createCommandArguments(argv);
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  expect(result.exitCode).toBe(0);
  expect("stderr" in result ? result.stderr : stderr).toBe("");
  const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.gif") : files.get("out.gif")!;
  const image = decodeImage(output, { animated: true });
  expect(image).toMatchObject({ width: 1, height: 2, pages: 2, delay: [200, 400], loop: 0 });
  expect([...image.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
  for (const page of [0, 1]) {
    const name = `out-${page}.png`;
    const png = decodeImage(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/" + name) : files.get(name)!);
    expect(png).toMatchObject({ width: 1, height: 1 });
    expect(png.data[3]).toBe(image.data[page * 4 + 3]);
    if (png.data[3]) expect([...png.data]).toEqual([...image.data.subarray(page * 4, page * 4 + 4)]);
  }
  if (variant === "over" || variant === "opaque") {
    expect([...image.data.subarray(4, 8)]).toEqual(variant === "over" ? [255, 0, 0, 255] : [0, 255, 0, 255]);
  } else {
    expect(image.data[7]).toBe(0);
  }
});
