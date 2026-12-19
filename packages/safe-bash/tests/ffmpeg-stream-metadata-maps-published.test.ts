import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { toByteSource } from "safe-bash-contracts";

// Inspect Matroska TrackEntry and Tag elements independently of FFmpeg/FFprobe.
function streamTags(bytes: Buffer) {
  const elements = (start = 0, end = bytes.length) => {
    const result: { id: number; start: number; end: number }[] = [];
    const vint = (offset: number, size: boolean) => {
      let length = 1;
      while (length <= 8 && (bytes[offset]! & (0x80 >> (length - 1))) === 0) length++;
      assert.ok(length <= 8 && offset + length <= end);
      let value = size ? bytes[offset]! & (0xff >> length) : bytes[offset]!;
      for (let index = 1; index < length; index++) value = value * 256 + bytes[offset + index]!;
      return { value, length };
    };
    while (start < end) {
      const id = vint(start, false);
      const size = vint(start + id.length, true);
      start += id.length + size.length;
      assert.ok(start + size.value <= end);
      result.push({ id: id.value, start, end: start + size.value });
      start += size.value;
    }
    return result;
  };
  const children = (parent: { start: number; end: number }) => elements(parent.start, parent.end);
  const segment = elements().find(element => element.id === 0x18538067)!;
  const contents = children(segment);
  const tracks = children(contents.find(element => element.id === 0x1654ae6b)!)
    .filter(element => element.id === 0xae).map(entry => {
      const fields = children(entry);
      const uid = fields.find(element => element.id === 0x73c5)!;
      const tags: Record<string, string> = {};
      for (const [id, key] of [[0x536e, "title"], [0x22b59c, "language"]] as const) {
        const field = fields.find(element => element.id === id);
        if (field) tags[key] = bytes.toString("utf8", field.start, field.end);
      }
      return { uid: bytes.subarray(uid.start, uid.end).toString("hex"), tags };
    });
  for (const parent of contents.filter(element => element.id === 0x1254c367)) {
    for (const tag of children(parent).filter(element => element.id === 0x7373)) {
      const fields = children(tag);
      const targets = fields.find(element => element.id === 0x63c0)!;
      const uid = children(targets).find(element => element.id === 0x63c5);
      const track = uid && tracks.find(track => track.uid === bytes.subarray(uid.start, uid.end).toString("hex"));
      if (!track) continue;
      for (const simple of fields.filter(element => element.id === 0x67c8)) {
        const values = children(simple);
        const name = values.find(element => element.id === 0x45a3)!;
        const value = values.find(element => element.id === 0x4487)!;
        track.tags[bytes.toString("utf8", name.start, name.end).toLowerCase()] = bytes.toString("utf8", value.start, value.end);
      }
    }
  }
  return tracks.map(({ tags }) => [tags.title, tags.artist, tags.language ?? "eng"]);
}

test("bundled ffmpeg maps global, chapter and stream metadata into selected output streams", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfmpegCommand();
  const input = readFileSync(new URL("./fixtures/media/metadata-map.mkv", import.meta.url));
  const original = [["Alice", undefined, "eng"], ["Bob", undefined, "fra"]];
  const album = ["Album", "Pat", "und"];
  const chapter = ["Second", "Bob", "und"];
  const empty = [undefined, undefined, "und"];
  assert.deepEqual(streamTags(input), original);
  try {
    await writeFuseFile(fs, "/in.mkv", input);
    await writeFuseFile(fs, "/in.meta", new TextEncoder().encode(
      ";FFMETADATA1\ntitle=Album\nartist=Pat\n" +
      "[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=100\ntitle=First\nartist=Ann\n" +
      "[CHAPTER]\nTIMEBASE=1/1000\nSTART=100\nEND=200\ntitle=Second\nartist=Bob\n"
    ));
    for (const { options, tags } of [
      { options: [], tags: original },
      { options: ["-map_metadata:s", "1:g"], tags: [album, album] },
      { options: ["-map_metadata:s:a:1", "1"], tags: [empty, album] },
      { options: ["-map_metadata:s:a", "1:c:1"], tags: [chapter, chapter] },
      { options: ["-map_metadata:s:a:0", "1:c:0"], tags: [["First", "Ann", "und"], empty] },
      { options: ["-map_metadata:s", "1:g", "-map_metadata:s", "1:c:1"], tags: [album, album] },
      { options: ["-map_metadata:s", "1:c:1", "-map_metadata:s", "1:g"], tags: [chapter, chapter] },
      { options: ["-map_metadata:s", "1:g", "-metadata:s:a:0", "title=Edited"], tags: [["Edited", "Pat", "und"], album] },
      { options: ["-map_metadata:s:a:0", "0:s:a:1"], tags: [["Bob", undefined, "fra"], empty] },
      { options: ["-map_metadata:s:a", "0:s:a:1", "-map_metadata:s:a", "0:s:a:0"], tags: [["Bob", undefined, "fra"], ["Bob", undefined, "fra"]] }
    ]) {
      let stderr = "";
      const result = await command.execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
        args: ["-y", "-v", "error", "-i", "/in.mkv", "-f", "ffmetadata", "-i", "/in.meta",
          "-map", "0:a", "-c", "copy", "-map_chapters", "-1", ...options, "/out.mkv"],
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, `${options.join(" ")}: ${stderr}`);
      assert.deepEqual(streamTags(Buffer.from(await readFuseFile(fs, "/out.mkv"))), tags, options.join(" "));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
  } finally {
    await fs.destroy();
  }
});
