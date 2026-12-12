import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";
import { nativeRequest } from "./fuse-driver.js";
import { decodeResult, encodeRequest } from "./fuse-wire.js";

test("device session callbacks can read null and retire the admitted random handle", { timeout: 5000 }, async t => {
  const bash = new RustWasmBash({ deviceView: "provided", files: { "/workspace/value": "ok" } });
  bash.mountDevices();
  const refs = {
    key: (_kind, key) => key,
    token: (_kind, scope, id) => ({ scope, id }),
    domain: (tag, scope) => ({ tag, scope }),
    revision: bytes => bytes,
  };
  function request(op, ...args) {
    return decodeResult(op, nativeRequest(bash, encodeRequest(op, args, refs), undefined, true), refs);
  }
  try {
    const root = request("root");
    const dev = request("lookup", root, Buffer.from("dev"));
    const random = request("lookup", dev.ino, Buffer.from("urandom"));
    const fh = request("open", random.ino, { access: "read", special: "character" });
    let calls = 0;
    t.mock.method(globalThis.crypto, "getRandomValues", bytes => {
      calls++;
      const empty = request("lookup", dev.ino, Buffer.from("null"));
      const nested = request("open", empty.ino, { access: "read", special: "character" });
      assert.deepEqual(request("read", empty.ino, nested, 0n, 3), new Uint8Array());
      request("release", empty.ino, nested, {});
      request("forget", empty.ino, 1);
      assert.throws(() => request("getattr", empty.ino, undefined, {}), /EBADF/);
      request("release", random.ino, fh, {});
      request("forget", random.ino, 1);
      assert.throws(() => request("getattr", random.ino, undefined, {}), /EBADF/);
      return bytes.fill(0x61);
    });
    assert.deepEqual(request("read", random.ino, fh, 0n, 3), Uint8Array.of(97, 97, 97));
    assert.equal(calls, 1);
    assert.throws(() => request("read", random.ino, fh, 0n, 3), /EBADF/);
    request("forget", dev.ino, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(bash.fs, "/workspace/value")), "ok");
  } finally {
    await bash.dispose();
  }
});
