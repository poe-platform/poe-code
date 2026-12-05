import assert from "node:assert/strict";
import test from "node:test";
import {RustAes} from "safe-bash-checksum-engine/aes";
import {decryptAesToStaging, encryptAesPayload, encryptAesStream} from "./zip/aes.js";

const encryption = {aes: {strength: 128 as const, version: 2 as const}, password: new TextEncoder().encode("password"), entropy: async (size: number) => new Uint8Array(size)};
const input = Uint8Array.of(1, 2, 3);

test("ZIP decryption destroys the cipher even when closing its source throws", async ({mock}) => {
  const signal = new AbortController().signal;
  const wire = await encryptAesPayload((async function* () { yield input; })(), encryption, input.length, signal);
  const reason = new Error("source close failed");
  const source = (async function* () { yield wire; })();
  source.return = async () => { throw reason; };
  const destroy = mock.method(RustAes.prototype, "destroy");
  const decrypted = decryptAesToStaging(source, wire.length, encryption.password, encryption.aes, signal)[Symbol.asyncIterator]();
  assert.deepEqual((await decrypted.next()).value, input);
  await assert.rejects(decrypted.return!(), error => error === reason);
  assert.equal(destroy.mock.callCount(), 1);
  const cipher = destroy.mock.calls[0]!.this as RustAes;
  assert.throws(() => cipher.xorZipCtr(input), /destroyed/);
});

test("ZIP encryption destroys the cipher when its consumer stops after the header", async ({mock}) => {
  const destroy = mock.method(RustAes.prototype, "destroy");
  const encrypted = encryptAesStream((async function* () { yield input; })(), encryption, input.length, new AbortController().signal)[Symbol.asyncIterator]();
  assert.equal((await encrypted.next()).done, false);
  await encrypted.return!();
  assert.equal(destroy.mock.callCount(), 1);
});
