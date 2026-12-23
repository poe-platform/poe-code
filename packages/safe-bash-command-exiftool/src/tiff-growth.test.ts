import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import cases from "./tiff-growth-cases.json" with { type: "json" };

const signal = new AbortController().signal;

async function invoke(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], options?: ExiftoolCommandOptions) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return stdout;
}

function entries(bytes: Uint8Array, offset?: number): Map<number, number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), little = bytes[0] === 73;
  offset ??= view.getUint32(4, little);
  return new Map(Array.from({ length: view.getUint16(offset, little) }, (_, i) => {
    const start = offset + 2 + i * 12;
    return [view.getUint16(start, little), start];
  }));
}

for (const { name, hex } of cases) {
  test(`TIFF ${name} bounds twelve equal-length Artist edits and preserves pixels and GeoTIFF`, async () => {
    const fs = createMemoryFuseFileSystem(), original = new Uint8Array(Buffer.from(hex, "hex"));
    await writeFuseFile(fs, "/a.tif", original);
    let size = 0;
    for (let i = 0; i < 12; i++) {
      const artist = i % 2 ? "River" : "Ocean";
      await invoke(fs, ["-overwrite_original", "-Artist=" + artist, "a.tif"]);
      const edited = await readFuseFile(fs, "/a.tif");
      if (i === 0) size = edited.length;
      assert.equal(edited.length, size, `edit ${i + 1}`);
      assert.equal(await invoke(fs, ["-s3", "-Artist", "a.tif"]), artist + "\n");
      const view = new DataView(edited.buffer, edited.byteOffset, edited.length), little = edited[0] === 73;
      assert.deepEqual(edited.slice(0, 4), original.slice(0, 4));
      assert.equal(view.getUint32(entries(edited).get(273)! + 8, little), 512);
      assert.equal(edited[512], 0x87);
      // Opaque GeoTIFF entries and their out-of-line values keep their offsets.
      for (const [tag, start] of entries(original)) if (tag !== 315) {
        const target = entries(edited).get(tag)!;
        assert.deepEqual(edited.slice(target, target + 12), original.slice(start, start + 12));
      }
      assert.deepEqual(edited.slice(8, original.length), original.slice(8));
    }
    const before = await readFuseFile(fs, "/a.tif");
    for (const limits of [{ maxOutputBytes: before.length - 1 }, { maxWork: 1 }, { maxRetainedBytes: 1 }]) {
      await assert.rejects(invoke(fs, ["-overwrite_original", "-Artist=Ocean", "a.tif"], { limits }), /budget/);
      assert.deepEqual(await readFuseFile(fs, "/a.tif"), before);
      assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    }
  });
}

for (const little of [true, false]) {
  for (const alias of ["strip", "tile", "thumbnail", "value", "directory"]) {
    test(`TIFF ${little ? "LE" : "BE"} preserves shared ${alias} bytes while reclaiming metadata`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/a.tif", Buffer.from(cases.find(c => c.name === (little ? "<0-3" : ">0-3"))!.hex, "hex"));
      await invoke(fs, ["-overwrite_original", "-Artist=Ocean", "a.tif"]);
      const initial = await readFuseFile(fs, "/a.tif"), root = entries(initial);
      const input = new Uint8Array(initial.length + (alias === "value" ? 18 : 0));
      input.set(initial);
      const view = new DataView(input.buffer), rootOffset = view.getUint32(4, little);
      const artistOffset = view.getUint32(root.get(315)! + 8, little);
      if (alias === "value") {
        view.setUint32(rootOffset + 2 + root.size * 12, initial.length, little);
        view.setUint16(initial.length, 1, little);
        view.setUint16(initial.length + 2, 65000, little);
        view.setUint16(initial.length + 4, 2, little);
        view.setUint32(initial.length + 6, 6, little);
        view.setUint32(initial.length + 10, artistOffset, little);
      } else if (alias === "directory") {
        // An unrelated next-directory reference aliases IFD0 itself.
        view.setUint32(rootOffset + 2 + root.size * 12, rootOffset, little);
      } else {
        const [offsetTag, countTag] = alias === "strip" ? [273, 279] : alias === "tile" ? [324, 325] : [513, 514];
        view.setUint16(root.get(273)!, offsetTag!, little);
        view.setUint16(root.get(279)!, countTag!, little);
        view.setUint32(root.get(273)! + 8, artistOffset, little);
      }
      await writeFuseFile(fs, "/a.tif", input);
      let size = 0;
      for (let i = 0; i < 3; i++) {
        await invoke(fs, ["-overwrite_original", "-Artist=" + (i % 2 ? "Ocean" : "River"), "a.tif"]);
        const edited = await readFuseFile(fs, "/a.tif");
        assert.deepEqual(edited.slice(artistOffset, artistOffset + 6), input.slice(artistOffset, artistOffset + 6));
        if (alias === "directory") assert.deepEqual(edited.slice(rootOffset, initial.length), input.slice(rootOffset, initial.length));
        if (alias === "value") assert.deepEqual(edited.slice(initial.length, input.length), input.slice(initial.length));
        if (i === 0) size = edited.length;
        assert.equal(edited.length, size);
      }
    });
  }
}
