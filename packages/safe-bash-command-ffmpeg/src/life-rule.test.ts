import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand } from "./index.js";
import { renderLife } from "./life.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 RGB24 recordings for the same seeded grid under B3/S23 and B36/S23.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/life-rule.json.gz", import.meta.url))).toString()) as
  Record<string, { case: { args: string[] }; expected: string }>;

for (const [name, fixture] of Object.entries(fixtures)) {
  it(`life rule matches FFmpeg 7.0.2: ${name}`, async () => {
    const files = new Map<string, Uint8Array>();
    let errors = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, errors);
    assert.equal(Buffer.from(files.get("/out")!).toString("hex"), fixture.expected);
  });
}

for (const rule of ["B36/S23", "s23/b36", "6216"]) {
  it(`life accepts equivalent rule ${rule}`, () => {
    const steps = renderLife(16, 8, 4, 4, { seed: "42", ratio: "0.5", rule }, new MediaBudgetTracker());
    let result = steps.next();
    while (!result.done) result = steps.next();
    const rgb = result.value.flatMap(frame => Array.from(frame.data).filter((_, i) => i % 4 !== 3));
    assert.equal(Buffer.from(rgb).toString("hex"), fixtures["16/life/rule/active"]!.expected);
  });
}

for (const [rule, lit] of [["B/S8", [9, 9, 9]], ["B8/S", [9, 0, 0]], ["B0/S", [9, 0, 9]], ["0", [9, 0, 0]]] as const) {
  it(`life applies birth and survival separately for ${rule}`, () => {
    const steps = renderLife(3, 3, 3, 1, { seed: "42", ratio: "1", rule }, new MediaBudgetTracker());
    let result = steps.next();
    while (!result.done) result = steps.next();
    assert.deepEqual(result.value.map(frame => frame.data.filter((value, i) => i % 4 === 0 && value === 255).length), lit);
  });
}

for (const rule of ["B9/S23", "B3/Sx", "B3/S23/invalid", "B3 S23", "1.5", "0x1808"]) {
  it(`life rejects invalid rule ${rule} before allocating`, () => {
    const steps = renderLife(16, 8, 4, 4, { rule }, new MediaBudgetTracker({ maxMemoryBytes: 1 }));
    assert.throws(() => steps.next(), /life: invalid rule/);
  });
}
