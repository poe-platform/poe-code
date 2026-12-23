import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, dashAst } from "./index.js";

it("groups parsed DASH streams in program zero without reading representations again", () => {
  const media = createSyntheticMp4({ width: 16, height: 16, frameCount: 2, includeAudio: true });
  const manifest = new TextEncoder().encode('<MPD><Period><AdaptationSet><Representation><BaseURL>video.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>');
  let reads = 0;
  const probe = dashAst().probe(manifest, {
    resolveResource() { reads++; return media; }
  });
  assert.equal(reads, 1);
  assert.equal(probe.format.nb_programs, 1);
  assert.equal(probe.programs?.length, 1);
  const program = probe.programs[0]!;
  assert.equal(program.program_id, 0);
  assert.equal(program.program_num, 0);
  assert.equal(program.nb_streams, 2);
  assert.strictEqual(program.streams, probe.streams);
});
