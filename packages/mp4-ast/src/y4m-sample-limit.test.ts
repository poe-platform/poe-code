import assert from "node:assert/strict";
import { it } from "node:test";
import { parseY4m, y4mAst } from "./containers/adapters.js";
import { MediaBudgetTracker, MediaLimitExceededError } from "./types.js";

const header = Buffer.from("YUV4MPEG2 W4 H2 F25:1 Ip A1:1 C420jpeg\n");

for (const tag of ["FRAME\n", "FRAME Xlong=hello\n"]) {
  const bytes = Buffer.concat([header, ...[0, 1, 2, 3].flatMap(frame => [
    Buffer.from(tag), Buffer.from(Array.from({ length: 12 }, (_, pixel) => frame + pixel))
  ])]);

  it(`checks actual Y4M records against the sample limit with ${tag.trim()} headers`, () => {
    const ast = y4mAst();
    for (const options of [
      { limits: { maxSamplesPerTrack: 3 } },
      { budget: new MediaBudgetTracker({ maxSamplesPerTrack: 3 }) }
    ]) {
      for (const parse of [parseY4m, ast.parse, ast.probe]) {
        assert.throws(() => parse(bytes, options), (error: unknown) => {
          assert.ok(error instanceof MediaLimitExceededError);
          assert.equal(error.limitName, "maxSamplesPerTrack");
          assert.equal(error.actualValue, 4);
          return true;
        });
      }
    }
    const probe = ast.probe(bytes, { limits: { maxSamplesPerTrack: 4 }, showPackets: true });
    assert.equal(probe.packets!.length, 4);
    assert.deepEqual(probe.packets!.map(packet => packet.pos),
      [0, 1, 2, 3].map(frame => String(header.length + tag.length + frame * (tag.length + 12))));
  });
}

it("does not count incomplete Y4M records against the sample limit", () => {
  const bytes = Buffer.concat([header, Buffer.from("FRAME\n"), Buffer.alloc(11)]);
  assert.equal(parseY4m(bytes, { limits: { maxSamplesPerTrack: 0 } }).tracks[0]!.samples.length, 0);
  assert.throws(() => parseY4m(Buffer.concat([bytes, Buffer.alloc(1)]), {
    limits: { maxSamplesPerTrack: 0 }
  }), MediaLimitExceededError);
});
