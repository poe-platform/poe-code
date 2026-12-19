import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { fixture } from "../commands/helpers.js";

// Two tiny simultaneous Opus logical streams, with empty tags.
const bytes = Buffer.from("T2dnUwACAAAAAAAAAAAHAAAAAAAAAI8dZQgBE09wdXNIZWFkAQI4AQAAAAAAAABPZ2dTAAIAAAAAAAAAAAgAAAAAAAAAl+0lGAETT3B1c0hlYWQBAjgBAAAAAAAAAE9nZ1MAAAAAAAAAAAAABwAAAAEAAAAYwBGoARBPcHVzVGFncwAAAAAAAAAAT2dnUwAAAAAAAAAAAAAIAAAAAQAAAAWuaxMBEE9wdXNUYWdzAAAAAAAAAABPZ2dTAASAuwAAAAAAAAcAAAACAAAArNc+cwEBAU9nZ1MABIC7AAAAAAAACAAAAAIAAAC+DGqbAQEB", "base64");

test("bundled ffprobe enforces maxStreams on retained Ogg input", async () => {
  for (const maxStreams of [1, 2]) {
    const fs = await fixture({ "input.ogg": bytes });
    const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands({ limits: { maxStreams } }));
    try {
      const result = await shell.exec("ffprobe -show_streams -of json input.ogg");
      if (maxStreams === 1) {
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes("maxStreams"));
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).streams.length, 2);
      }
    } finally { await shell.dispose(); }
  }
});
