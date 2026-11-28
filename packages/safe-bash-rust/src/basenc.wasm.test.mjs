import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust basenc encodes binary data and accepts lowercase hex without a bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [encoding, expected] of [
      ["base64", "AAH+/w=="], ["base64url", "AAH-_w=="],
      ["base32", "AAA757Y="], ["base32hex", "000VTVO="],
      ["base16", "0001FEFF"], ["base2msbf", "00000000000000011111111011111111"],
      ["base2lsbf", "00000000100000000111111111111111"], ["z85", "00i90"],
    ]) {
      const result = await shell.exec(`printf '\\000\\001\\376\\377' | basenc --${encoding} -w0`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], encoding);
      const decoded = await shell.exec(`printf '%s' '${expected}' | basenc --${encoding} -d | basenc --base16 -w0`);
      assert.deepEqual([decoded.exitCode, decoded.stdout, decoded.stderr], [0, "0001FEFF", ""], encoding);
    }
    const hex = await shell.exec("printf 'fF00aB' | basenc --base16 -d | basenc --base16 -w0");
    assert.deepEqual([hex.exitCode, hex.stdout, hex.stderr], [0, "FF00AB", ""]);
    const incomplete = await shell.exec("printf hello | basenc --z85 -w0");
    assert.deepEqual([incomplete.exitCode, incomplete.stdout, incomplete.stderr], [1, "", "basenc: invalid input (length must be multiple of 4 characters)\n"]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
