import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { executeWithFiles } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

const frames = [
  Buffer.from("031425364758697a8b9cadbecfe0f102132435465768798a576e859cb3cae1f80f263d54", "hex"),
  Buffer.from("2233445566778899aabbccddeeff102132435465768798a9627990a7bed5ec031a31485f", "hex")
];
const input = Buffer.concat([
  Buffer.from("YUV4MPEG2 W6 H4 F30000:1001 Ip A4:3 C420jpeg XCOLORRANGE=FULL\n"),
  ...frames.flatMap(frame => [Buffer.from("FRAME\n"), frame])
]);

for (const format of ["framemd5", "framehash", "framecrc"]) {
  it(`stream-copies original Y4M packets into ${format}`, async () => {
    const files = new Map([["/in", input]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "yuv4mpegpipe", "-i", "/in", "-c:v", "copy", "-f", format, "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const lines = new TextDecoder().decode(files.get("/out")!).split("\n");
    assert.ok(lines.includes("#dimensions 0: 6x4"));
    assert.ok(lines.includes("#sar 0: 4/3"));
    const [num, den] = lines.find(line => line.startsWith("#tb 0: "))!.slice(7).split("/").map(Number);
    const rows = lines.filter(line => line && !line.startsWith("#")).map(line => line.split(",").map(field => field.trim()));
    assert.equal(rows.length, frames.length);
    for (const [index, frame] of frames.entries()) {
      const [stream, dts, pts, duration, size, digest] = rows[index]!;
      assert.equal(stream, "0");
      assert.equal(Number(dts) * num! * 30000, index * 1001 * den!);
      assert.equal(Number(pts) * num! * 30000, index * 1001 * den!);
      assert.equal(Number(duration) * num! * 30000, 1001 * den!);
      assert.equal(Number(size), frame.length);
      let a = 0, b = 0;
      for (const byte of frame) { a = (a + byte) % 65521; b = (b + a) % 65521; }
      assert.equal(digest, format === "framecrc" ? `0x${(b * 65536 + a).toString(16).padStart(8, "0")}`
        : createHash(format === "framemd5" ? "md5" : "sha256").update(frame).digest("hex"));
    }
  });
}

it("still hashes converted RGBA when Y4M is decoded", async () => {
  const files = new Map([["/in", input]]);
  let stderr = "", stdout = "";
  const result = await executeWithFiles(createFfmpegCommand(), {
    args: ["-v", "error", "-i", "/in", "-pix_fmt", "rgba", "-f", "framemd5", "-"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(stdout.split("\n").filter(line => line && !line.startsWith("#"))
    .map(line => line.split(",").slice(4).map(field => field.trim())), [
      ["96", "6bf4709a29d138428cc8f0b84cd5ee04"],
      ["96", "bbe33e1a18e6904be9378f00ec78156e"]
    ]);
});
