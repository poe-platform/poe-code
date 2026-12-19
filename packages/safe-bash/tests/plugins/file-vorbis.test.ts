import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { fileCommands } from "../../src/commands/file/index.js";

// Identification page from 960 silent PCM frames encoded by FFmpeg 5.1.4 WASM at 8 kHz mono.
const bytes = Buffer.from("4f67675300020000000000000000987efc690000000020f85077011e01766f726269730000000001401f00000000000080570000000000009901", "hex");
const description = "Ogg data, Vorbis audio, mono, 8000 Hz, ~22400 bps\n";

test("bundled file describes Vorbis from a virtual path and split stdin, preserving MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(fileCommands());
  try {
    await writeFuseFile(fs, "/input", bytes);
    for (const [options, expected] of [["-b", description], ["-bi", "audio/ogg; charset=binary\n"]]) {
      const path = await shell.exec(`file ${options} /input`);
      assert.equal(path.exitCode, 0, path.stderr);
      assert.equal(path.stderr, "");
      assert.equal(path.stdout, expected);
      for (const split of [1, 17, 64]) {
        const stdin = (async function* () {
          for (let offset = 0; offset < bytes.length; offset += split) yield bytes.subarray(offset, offset + split);
        })();
        const result = await shell.exec(`file ${options} -`, { stdin });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
      }
    }
  } finally { await shell.dispose(); }
});

test("bundled file respects the Vorbis sniff cap and closes stdin with partial metadata", async () => {
  for (const [maximum, expected] of [[35, "Ogg data, Vorbis audio\n"], [44, "Ogg data, Vorbis audio, mono, 8000 Hz\n"], [52, description]] as const) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(fileCommands({ limits: { maxSniffBytes: maximum } }));
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, maximum)) yield Uint8Array.of(byte);
        assert.fail("read beyond the sniff cap");
      } finally { closed = true; }
    })();
    try {
      await writeFuseFile(fs, "/input", bytes);
      const named = await shell.exec("file -b -P bytes=1000 /input");
      assert.equal(named.exitCode, 0, named.stderr);
      assert.equal(named.stderr, "");
      assert.equal(named.stdout, expected);
      const result = await shell.exec("file -b -", { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
      assert.equal(closed, true);
    } finally { await shell.dispose(); }
  }
});
