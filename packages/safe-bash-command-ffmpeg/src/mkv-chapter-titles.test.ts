import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, probeMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfprobeCommand } from "safe-bash-command-ffprobe/media";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "../../mp4-ast/src/fixtures/chapter-title-presence.json" with { type: "json" };

// Inspect the physical EBML tree independently of the media parser/probe.
function chapterDisplays(bytes: Uint8Array) {
  const chapters: { displays: number; names: string[] }[] = [];
  function walk(start: number, end: number, chapter?: typeof chapters[number]) {
    let position = start;
    function vint(stripMarker: boolean) {
      const first = bytes[position++]!;
      let mask = 0x80;
      let length = 1;
      while (!(first & mask)) { mask >>= 1; length++; }
      let value = stripMarker ? first & (mask - 1) : first;
      for (let i = 1; i < length; i++) value = value * 256 + bytes[position++]!;
      return value;
    }
    while (position < end) {
      const id = vint(false);
      const size = vint(true);
      const stop = position + size;
      assert.ok(stop <= end);
      if (id === 0xb6) { chapter = { displays: 0, names: [] }; chapters.push(chapter); }
      if (id === 0x80) chapter!.displays++;
      if (id === 0x85) chapter!.names.push(new TextDecoder().decode(bytes.subarray(position, stop)));
      if ([0x18538067, 0x1043a770, 0x45b9, 0xb6, 0x80].includes(id)) walk(position, stop, chapter);
      position = stop;
    }
  }
  walk(0, bytes.length);
  return chapters;
}

const trim = fixture.cases.find(row => row.name === "seek-20ms-duration40")!;
for (const row of [...fixture.cases, {
  ...trim, name: "untitled trim/rebase", untitled: true,
  chapters: trim.chapters.map(chapter => ({ ...chapter, tags: undefined }))
}]) {
  it(`preserves native Matroska chapter names and nanosecond boundaries: ${row.name}`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(row.untitled ? fixture.untitledHex : fixture.titledHex, "hex"),
      "/in2": Buffer.from(fixture.secondHex, "hex")
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: row.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.deepEqual(chapterDisplays(output), row.chapters.map(chapter => ({
      displays: chapter.tags ? 1 : 0, names: chapter.tags ? [chapter.tags.title] : []
    })));
    assert.deepEqual(probeMkv(output).chapters, row.chapters.map(chapter => ({ ...chapter, tags: chapter.tags ?? {} })));
  });
}

it("copies explicitly empty chapter names and probes native absent names", async () => {
  const document = parseMkv(Buffer.from(fixture.titledHex, "hex"));
  const empty = serializeMkv({ ...document, chapters: document.chapters!.map(chapter => ({
    ...chapter, title: "", tags: { title: "" }
  })) });
  assert.deepEqual(chapterDisplays(empty), Array.from({ length: 3 }, () => ({ displays: 1, names: [""] })));
  const volume = Volume.fromJSON({ "/in": Buffer.from(empty), "/native": Buffer.from(fixture.untitledHex, "hex") });
  const context = {
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } }
  };
  const copy = await executeWithVolume(createFfmpegCommand(), {
    ...context, args: ["-v", "error", "-i", "/in", "-map", "0", "-c", "copy", "-f", "matroska", "/out"],
    stdout: { async write() {} }
  } as never, volume);
  assert.equal(copy.exitCode, 0);
  assert.deepEqual(chapterDisplays(volume.readFileSync("/out") as Buffer), chapterDisplays(empty));
  let stdout = "";
  const probe = await executeWithVolume(createFfprobeCommand(), {
    ...context, args: ["-v", "error", "-show_chapters", "-of", "json", "/native"],
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(probe.exitCode, 0);
  assert.deepEqual(JSON.parse(stdout).chapters, fixture.cases.find(row => row.untitled)!.chapters);
});
