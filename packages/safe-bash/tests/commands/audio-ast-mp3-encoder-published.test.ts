import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseAudio } from "../../src/audio-ast.js";

test("bundled audio parser keeps the verified Xing encoder separate from ID3", () => {
  const bytes = readFileSync(new URL("../../../safe-bash-command-ffprobe/src/fixtures/safe-bash-command-audio/vbr.mp3", import.meta.url));
  const audio = parseAudio(bytes);
  assert.deepEqual(audio.streams[0]!.tags, { encoder: "Lavc63.1." });
  assert.deepEqual(audio.tags, { title: "Audio differential", encoder: "Lavf63.1.101" });
});
