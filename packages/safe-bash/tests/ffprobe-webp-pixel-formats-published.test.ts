import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// 11x7 WebP fixtures; pixel formats recorded with FFmpeg 5.1.4 showinfo.
const cases = [
  {
    "lossless": true,
    "alpha": false,
    "pixFmt": "argb",
    "webp": "UklGRioAAABXRUJQVlA4TB4AAAAvCoABAM1lRP8DhNlGfBMe0GDudQBzO0kxARyjHAA="
  },
  {
    "lossless": false,
    "alpha": false,
    "pixFmt": "yuv420p",
    "webp": "UklGRsoAAABXRUJQVlA4IL4AAAAwBACdASoLAAcAAMASJbACdDKZvYr/XL+zeschgCdAOUc/vhe91larrQAA/kW17Xg6rz3kUZG3+bgzcfmgR+r0p5Lk4XKlwg/O/jajkP08PhQkYJMl5E++tgQ1TwQ/vnSoZ+n/W0/vr+RX/7mpHUGRgq+unBseQXZi+Wz87P5voNLjviL99sO9dMHhEvw86f5tYysy08uff//QTl5f/9exXH1nu/sHNRk0XQv/fGWvWQf64/RZV/hr/g3/0kAA"
  },
  {
    "lossless": true,
    "alpha": true,
    "pixFmt": "argb",
    "webp": "UklGRjQAAABXRUJQVlA4TCgAAAAvCoABEM1lRP8DZNlIQEdy/tMJ/fQAcztJBNk2QPOH2X6YCfADY3gA"
  },
  {
    "lossless": false,
    "alpha": true,
    "pixFmt": "yuva420p",
    "webp": "UklGRhQBAABXRUJQVlA4WAoAAAAQAAAACgAABgAAQUxQSBkAAAABuYzof4BM2kZQ/Ysp9bNrAiImYAKKUQcAAFZQOCDUAAAA0AQAnQEqCwAHAADAEiWwAnRHAH8zygD9VesA/UD/AeqORg//hOAA/TM84zZboAAA/qzdD7ejwvQ9svC7tbCr//k0NmPLSHgd0hZ4z+zr0O5Ssjwd8tr4iLeN3/+aLwLDl7ojAlPb/TyzR9/D6FvqoPr/sK7wk/9BO9nhoE75Bw1RXkUiujeb/Elb1wf+9GnS2nxif/5U1DmlwbYAI2Af6XbOzj9Yf+8fKHu9bdGfkfHWjITWlOv//Ir/rBOP/G6qYkjdrdfMfk/9IP/8uN/4+gjcgAA="
  }
];

for (const { lossless, alpha, pixFmt, webp } of cases) {
  test(`bundled ffprobe reports WebP ${pixFmt}, lossless=${lossless}, alpha=${alpha}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(webp, "base64");
    for (const [filename, format] of [["/a.webp", []], ["/a.bin", []], ["/a.bin", ["-f", "image2"]]] as const) {
      await writeFuseFile(fs, filename, bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", ...format, "-show_entries",
          "stream=codec_name,width,height,pix_fmt:frame=width,height,pix_fmt", "-of", "json", filename],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const report = JSON.parse(stdout);
      const context = `${filename} ${format.join(" ")}`;
      assert.deepEqual(report.streams, [{ codec_name: "webp", width: 11, height: 7, pix_fmt: pixFmt }], context);
      assert.deepEqual(report.frames, [{ width: 11, height: 7, pix_fmt: pixFmt }], context);
    }
  });
}
