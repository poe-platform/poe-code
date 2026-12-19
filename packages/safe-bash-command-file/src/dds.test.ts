import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// 16 x 12 DDS image; file 5.45 describes DDS but keeps application/octet-stream.
const bytes = Buffer.from("RERTIHwAAAAPEAAADAAAABAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAABAAAAAAAAAACAAAAD/AAAAAP8AAAAA/wAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAADXHhn/1x4Z/9ceGf/XHhn/1x4Z/9ceGf/XHhn/1x4Z/wbcLf8G3C3/Btwt/wbcLf8G3C3/Btwt/wbcLf8G3C3/1x4Z/9ceGf/XHhn/1x4Z/9ceGf/XHhn/1x4Z/9ceGf8G3C3/Btwt/wbcLf8G3C3/Btwt/wbcLf8G3C3/Btwt/9ceGf/XHhn/1x4Z/9ceGf/XHhn/1x4Z/9ceGf/XHhn/Btwt/wbcLf8G3C3/Btwt/wbcLf8G3C3/Btwt/wbcLf/XHhn/1x4Z/9ceGf/XHhn/1x4Z/9ceGf/XHhn/1x4Z/wbcLf8G3C3/Btwt/wbcLf8G3C3/Btwt/wbcLf8G3C3/1x4Z/9ceGf/XHhn/1x4Z/9ceGf/XHhn/1x4Z/9ceGf8G3C3/Btwt/wbcLf8G3C3/Btwt/wbcLf8G3C3/Btwt/9ceGf/XHhn/1x4Z/9ceGf/XHhn/1x4Z/9ceGf/XHhn/Btwt/wbcLf8G3C3/Btwt/wbcLf8G3C3/Btwt/wbcLf8eMr7/HjK+/x4yvv8eMr7/HjK+/x4yvv8eMr7/HjK+//fcGf/33Bn/99wZ//fcGf/33Bn/99wZ//fcGf/33Bn/HjK+/x4yvv8eMr7/HjK+/x4yvv8eMr7/HjK+/x4yvv/33Bn/99wZ//fcGf/33Bn/99wZ//fcGf/33Bn/99wZ/x4yvv8eMr7/HjK+/x4yvv8eMr7/HjK+/x4yvv8eMr7/99wZ//fcGf/33Bn/99wZ//fcGf/33Bn/99wZ//fcGf8eMr7/HjK+/x4yvv8eMr7/HjK+/x4yvv8eMr7/HjK+//fcGf/33Bn/99wZ//fcGf/33Bn/99wZ//fcGf/33Bn/HjK+/x4yvv8eMr7/HjK+/x4yvv8eMr7/HjK+/x4yvv/33Bn/99wZ//fcGf/33Bn/99wZ//fcGf/33Bn/99wZ/x4yvv8eMr7/HjK+/x4yvv8eMr7/HjK+/x4yvv8eMr7/99wZ//fcGf/33Bn/99wZ//fcGf/33Bn/99wZ//fcGf8=", "base64");

test("file identifies extensionless DDS content and ignores a misleading dds suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  await writeFuseFile(fs, "/sample.dds", Buffer.from("ordinary text\n"));
  for (const [path, flags, expected] of [
    ["/sample", [], "Microsoft DirectDraw Surface (DDS)"],
    ["/sample", ["--mime-type"], "application/octet-stream"],
    ["/sample", ["-i"], "application/octet-stream; charset=binary"],
    ["/sample.dds", [], "ASCII text"],
    ["/sample.dds", ["--mime-type"], "text/plain"],
  ] as const) {
    const result = await run(["-b", ...flags, path], {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file handles split DDS headers and closes stdin at its sniff cap or conclusive prefix", async () => {
  for (const maximum of [7, 8, 33, 65536]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the sniff cap or conclusive header");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, maximum < 8 ? "data\n" : "Microsoft DirectDraw Surface (DDS)\n");
    assert.equal(closed, true);
  }
});

test("file bounds DDS filesystem reads even when the bytes parameter is larger", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [7, 8]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, maximum < 8 ? "data\n" : "Microsoft DirectDraw Surface (DDS)\n");
    assert.equal(readBytes, maximum);
  }
});
