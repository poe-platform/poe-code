import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import { editTiff } from "./tiff.js";
import corpus from "./tiff-conditional-cases.json" with { type: "json" };

function pages(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), little = bytes[0] === 73;
  const result = [];
  for (let offset = view.getUint32(4, little); offset;) {
    assert.ok(result.length < 2, "unexpected extra TIFF page");
    const count = view.getUint16(offset, little);
    const entries = new Map<number, { entry: Uint8Array; data: Uint8Array }>();
    for (let i = 0; i < count; i++) {
      const start = offset + 2 + i * 12, type = view.getUint16(start + 2, little);
      const length = view.getUint32(start + 4, little) * ({ 2: 1, 3: 2, 4: 4, 5: 8 }[type]!);
      assert.ok(Number.isFinite(length));
      const data = length <= 4 ? start + 8 : view.getUint32(start + 8, little);
      entries.set(view.getUint16(start, little), { entry: bytes.slice(start, start + 12), data: bytes.slice(data, data + length) });
    }
    const longs = (tag: number) => {
      const data = entries.get(tag)!.data, values = new DataView(data.buffer, data.byteOffset, data.length);
      return Array.from({ length: data.length / 4 }, (_, i) => values.getUint32(i * 4, little));
    };
    const lengths = longs(279);
    const strips = longs(273).map((start, i) => ({ offset: start, bytes: bytes.slice(start, start + lengths[i]!) }));
    const artist = entries.get(315)?.data;
    result.push({ offset, entries, strips, artist: artist ? new TextDecoder().decode(artist).replace(/\0+$/, "") : null });
    offset = view.getUint32(offset + 2 + count * 12, little);
  }
  assert.equal(result.length, 2);
  return result;
}

for (const fixture of corpus.cases.filter(fixture => fixture.name.endsWith("-different"))) {
  test(`TIFF ${fixture.name} keeps ordinary Artist writes, absent tags and resource limits`, () => {
    const input = new Uint8Array(Buffer.from(fixture.input, "base64"));
    const options = { signal: new AbortController().signal };
    for (const value of ["Carol", ""]) {
      const edited = editTiff(input, [{ name: "Artist", operation: "set", value }], options);
      assert.equal(pages(edited)[0]!.artist, value || null);
      assert.deepEqual(pages(edited)[1], pages(input)[1]);
      assert.deepEqual(pages(edited)[0]!.strips, pages(input)[0]!.strips);
      if (!value) assert.equal(editTiff(edited, [{ name: "Artist", operation: "remove", value: "Bobby" }], options), edited);
    }
    const assignments = [{ name: "Artist", operation: "remove" as const, value: "Alice" }];
    const size = editTiff(input, assignments, options).length;
    for (const limits of [{ maxOutputBytes: size - 1 }, { maxWork: 1 }, { maxRetainedBytes: 1 }]) {
      assert.throws(() => editTiff(input, assignments, { ...options, ...limits }), /budget/);
      assert.deepEqual(input, new Uint8Array(Buffer.from(fixture.input, "base64")));
    }
  });
}

for (const fixture of corpus.cases) for (const condition of fixture.conditions) {
  for (const mode of ["backup", "overwrite", "output"]) for (const width of [1, 65536]) {
    test(`TIFF ${fixture.name} Artist-=${condition.value} ${mode}, ${width}-byte reads`, async () => {
      const fs = createMemoryFuseFileSystem(), original = new Uint8Array(Buffer.from(fixture.input, "base64"));
      try {
        await writeFuseFile(fs, "/in.tif", original);
        let stdout = "", stderr = "";
        const args = ["-config", "", "-Artist-=" + condition.value,
          ...(mode === "overwrite" ? ["-overwrite_original"] : mode === "output" ? ["-o", "out.tif"] : []), "in.tif"];
        const result = await createExiftoolCommand().execute({ command: "exiftool", args, cwd: "/", env: {}, signal: new AbortController().signal,
          fs: { ...fs, read(ino, fh, offset, length, options) { return fs.read(ino, fh, offset, Math.min(length, width), options); } },
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(stderr, "");
        // Existing -o no-op wording is "created"; native's "copied" is a separate issue.
        assert.equal(stdout, mode === "output" ? "    1 image files created\n" : condition.changed
          ? "    1 image files updated\n" : "    0 image files updated\n    1 image files unchanged\n");
        const names = (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort();
        assert.deepEqual(names, mode === "output" ? ["in.tif", "out.tif"] : mode === "backup" && condition.changed
          ? ["in.tif", "in.tif_original"] : ["in.tif"]);
        if (mode === "output") assert.deepEqual(await readFuseFile(fs, "/in.tif"), original);
        if (mode === "backup" && condition.changed) assert.deepEqual(await readFuseFile(fs, "/in.tif_original"), original);
        const edited = await readFuseFile(fs, mode === "output" ? "/out.tif" : "/in.tif");
        if (!condition.changed) assert.deepEqual(edited, original);
        const before = pages(original), after = pages(edited);
        assert.equal(after[0]!.artist, condition.artist);
        assert.deepEqual(after[1], before[1]);
        assert.deepEqual(after[0]!.strips, before[0]!.strips);
        before[0]!.entries.delete(315);
        after[0]!.entries.delete(315);
        assert.deepEqual([...after[0]!.entries.keys()], [...before[0]!.entries.keys()]);
        for (const [tag, entry] of before[0]!.entries) {
          const actual = after[0]!.entries.get(tag)!;
          assert.deepEqual(actual.entry.slice(0, 8), entry.entry.slice(0, 8));
          assert.deepEqual(actual.data, entry.data);
        }
      } finally { await fs.destroy(); }
    });
  }
}
