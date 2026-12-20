import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";

it("uses the FFmpeg 7 parser fallback only for zero GIF delays", () => {
  const bytes = Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404000000002c0000000002000200000204044330050021f90404020000002c00000000020002000002040cc110050021f90404050000002c000000000200020000020404433005003b", "hex");
  const result = gifAst().probe(bytes, { showPackets: true, showFrames: true });
  assert.deepEqual(result.packets!.map(({ pts, dts, duration }) => ({ pts, dts, duration })), [
    { pts: 0, dts: 0, duration: 10 }, { pts: 10, dts: 10, duration: 2 }, { pts: 12, dts: 12, duration: 5 }
  ]);
  assert.deepEqual(result.frames!.map(({ pts, duration }) => ({ pts, duration })), [
    { pts: 0, duration: 10 }, { pts: 10, duration: 2 }, { pts: 12, duration: 5 }
  ]);
});
