import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, hlsAst } from "./index.js";

it("retains all HLS tracks in program zero without rereading segments", () => {
  const segment = createSyntheticMp4({ frameCount: 4, fps: 2, includeAudio: true });
  const reads: string[] = [];
  const probe = hlsAst().probe(new TextEncoder().encode("#EXTM3U\n#EXTINF:2,\npart.mp4\n#EXT-X-ENDLIST\n"), {
    resolveResource(uri) { reads.push(uri); return segment; }
  });
  assert.deepEqual(reads, ["part.mp4"]);
  assert.equal(probe.format.nb_programs, 1);
  assert.equal(probe.programs?.length, 1);
  const program = probe.programs![0]!;
  assert.equal(program.program_id, 0);
  assert.equal(program.program_num, 0);
  assert.equal(program.nb_streams, 2);
  assert.equal(program.streams, probe.streams);
});
