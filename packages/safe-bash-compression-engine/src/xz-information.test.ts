import assert from "node:assert/strict";
import test from "node:test";
import { loadRawCodecFactory } from "./codec-loader.js";

test("liblzma describes its version, supported filters, and actual preset settings", async () => {
  const module = (await loadRawCodecFactory("xz"))({});
  module._initialize?.();
  try {
    assert.equal(module.bridge_xz_info?.(0, 0, 0), 0);
    const text = (offset = 0) => new TextDecoder().decode(new Uint8Array(module.memory.buffer, module.bridge_output() + offset, module.bridge_produced() - offset));
    assert.equal(text(), "5.8.3");
    assert.equal(module.bridge_xz_info?.(0, 1, 0), 0);
    assert.ok(text().includes("lzma2"));
    new Uint8Array(module.memory.buffer, module.bridge_input(), 2).set([54, 0]);
    assert.equal(module.bridge_xz_info?.(module.bridge_input(), 2, 0), 0);
    assert.equal(text(16), "--lzma2=dict=8MiB,lc=3,lp=0,pb=2,mode=normal,nice=64,mf=bt4,depth=0");
    const memory = new DataView(module.memory.buffer, module.bridge_output(), 16);
    assert.equal(Math.ceil(memory.getFloat64(0, true) / 1024 ** 2), 94);
    assert.equal(Math.ceil(memory.getFloat64(8, true) / 1024 ** 2), 9);
    assert.equal(module.bridge_xz_info?.(module.bridge_input(), 2, 1), 0);
    assert.ok(text(16).startsWith("--lzma1="));
  } finally { module.bridge_destroy(); }
});
