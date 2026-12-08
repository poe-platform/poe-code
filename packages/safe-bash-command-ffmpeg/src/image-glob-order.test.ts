import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "./index.js";

for (const characters of [["\u{10000}", "\ue000"], ["b", "a"]]) {
  it(`image2 glob sorts UTF-8 bytes for ${JSON.stringify(characters)}`, async () => {
    const volume = new Volume();
    characters.forEach((character, i) => volume.writeFileSync(`/f${character}.png`, encodeImage({
      width: 2, height: 2, channels: 4,
      data: Uint8Array.from({ length: 16 }, (_, channel) => [i + 1, 0, 0, 255][channel % 4]!),
      format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true
    }, { format: "png" }).data));
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-f", "image2", "-pattern_type", "glob", "-i", "/f*.png", "/out%02d.png"],
      cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const pixels = [1, 2].map(index => decodeImage(volume.readFileSync(`/out0${index}.png`) as Buffer).data[0]);
    assert.deepEqual(pixels, [2, 1]);
  });
}

it("rejects a non-UTF-8 glob sibling without opening a replacement filename", async () => {
  const volume = new Volume();
  volume.writeFileSync("/�", "keep");
  let reads = 0, stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-f", "image2", "-pattern_type", "glob", "-i", "/*", "/out%02d.png"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume, memory => {
    const fs = memory.fuse!;
    return new Proxy(fs, { get(target, key) {
      if (key === "readdir") return async (...args: Parameters<typeof fs.readdir>) => {
        const page = await fs.readdir(...args);
        return { entries: [...page.entries, { name: Uint8Array.of(0xff), type: "file" as const, nextOffset: (page.entries.at(-1)?.nextOffset ?? 0n) + 1n }], eof: true };
      };
      if (key === "read") return async (...args: Parameters<typeof fs.read>) => { reads++; return fs.read(...args); };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /ENOTSUP.*UTF-8/);
  assert.equal(reads, 0);
  assert.equal(volume.readFileSync("/�", "utf8"), "keep");
  assert.deepEqual(volume.readdirSync("/"), ["�"]);
});

it("preserves a leading BOM when an image glob selects a filename", async () => {
  const volume = new Volume();
  for (const [name, red] of [["\ufeffframe.png", 1], ["frame.png", 2]] as const) volume.writeFileSync(`/${name}`, encodeImage({
    width: 1, height: 1, channels: 4, data: Uint8Array.of(red, 0, 0, 255),
    format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true
  }, {format: "png"}).data);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-f", "image2", "-pattern_type", "glob", "-i", "/\ufeff*.png", "/out%02d.png"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: {async write() {}},
    stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(decodeImage(volume.readFileSync("/out01.png") as Buffer).data[0], 1);
  assert.equal(decodeImage(volume.readFileSync("/frame.png") as Buffer).data[0], 2);
});
