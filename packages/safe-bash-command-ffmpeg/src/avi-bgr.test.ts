import { executeWithFiles } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseAvi } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

it("stream-copies native padded BGR AVI without changing its codec or pixels", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/mp4-ast/bgr24.avi", import.meta.url)));
    const files = new Map<string, Uint8Array>([["/in.avi", input]]);
    const errors: Uint8Array[] = [];
    const result = await executeWithFiles(createFfmpegCommand(), {
      args: ["-i", "/in.avi", "-c:v", "copy", "/out.avi"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, files);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const expected = parseAvi(input).tracks[0]!;
    const actual = parseAvi(files.get("/out.avi")!).tracks[0]!;
    assert.equal(actual.codecDescriptions[0]!.codecName, "rawvideo");
    assert.equal(actual.codecDescriptions[0]!.pixFmt, "bgr24");
    // Remuxing moves packets within the container; their payload and timing stay unchanged.
    assert.deepEqual(actual.samples.map(({ offset: ignoredOffset, ...sample }) => sample),
      expected.samples.map(({ offset: ignoredOffset, ...sample }) => sample));
    assert.deepEqual(actual.decodedVideoFrames, expected.decodedVideoFrames);
});
