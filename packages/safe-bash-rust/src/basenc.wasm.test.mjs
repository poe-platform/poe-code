import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import decodeCases from "../../safe-bash-base-encoding-engine/src/z85-decode-cases.json" with {type: "json"};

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

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} Z85 rejects NUL even with ignore-garbage`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of decodeCases) {
      const result = await shell.exec(`basenc --z85 ${item.ignore ? "-di" : "-d"}`, {stdin: Uint8Array.from(item.input)});
      assert.deepEqual([result.exitCode, [...result.stdoutBytes], result.stderr], [item.exitCode, item.stdout, item.stderr], JSON.stringify(item));
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
