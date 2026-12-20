import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";

it("keeps IRCAM packet timing when pipe duration is unknown", () => {
  const bytes = Buffer.alloc(1024 + 400);
  bytes.writeUInt32LE(0x0001a364, 0);
  bytes.writeFloatLE(8000, 4);
  bytes.writeUInt32LE(1, 8);
  bytes.writeUInt32LE(2, 12);
  const ast = ircamAst();
  const file = ast.probe(bytes, { showPackets: true, showFrames: true });
  const pipe = ast.probe(bytes, { seekable: false, showPackets: true, showFrames: true });
  assert.equal(file.streams[0]!.duration_ts, 200);
  assert.equal(file.streams[0]!.duration, "0.025000");
  assert.equal(file.format!.duration, "0.025000");
  assert.equal(pipe.streams[0]!.duration_ts, undefined);
  assert.equal(pipe.streams[0]!.duration, undefined);
  assert.equal(pipe.format!.duration, undefined);
  assert.deepEqual(pipe.packets, file.packets);
  assert.deepEqual(pipe.frames, file.frames);
});
