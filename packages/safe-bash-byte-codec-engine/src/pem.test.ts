import assert from "node:assert/strict";
import test from "node:test";
import {decodePem} from "./index.js";

test("PEM decoding retains arbitrary binary bytes and owns its result", () => {
  for (const length of [0, 1, 2, 3, 65535, 65536, 65537]) {
    const expected = Uint8Array.from({length}, (_, index) => index & 255);
    const input = new TextEncoder().encode(`-----BEGIN DATA-----\n${Buffer.from(expected).toString("base64")}\n-----END DATA-----\n`);
    const output = decodePem(input);
    input.fill(0);
    decodePem(new TextEncoder().encode("-----BEGIN DATA-----\nAQID\n-----END DATA-----"));
    assert.deepEqual(output, expected);
  }
});

test("PEM decoding validates typed input before allocating Wasm memory", () => {
  for (const input of [null, "PEM", new DataView(new ArrayBuffer(4)), {length: Infinity}]) {
    assert.throws(() => decodePem(input as unknown as Uint8Array), /Expected Uint8Array/);
  }
});

test("PEM decoding retains existing Base64 URL and trailing-bit compatibility", () => {
  for (const [body, expected] of [["AR==", [1]], ["AQ", [1]], ["_x", [255]], ["__9=", [255, 255]]] as const) {
    const input = `-----BEGIN DATA-----\n${body}\n-----END DATA-----`;
    assert.deepEqual(decodePem(new TextEncoder().encode(input)), new Uint8Array(expected));
  }
});

test("PEM decoding rejects malformed envelopes and padding without poisoning subsequent requests", () => {
  for (const input of [
    "-----BEGIN DATA-----\nAQ==AQ==\n-----END DATA-----",
    "-----BEGIN DATA-----\nAQ=\n-----END DATA-----",
    "-----BEGIN DATA-----\nA\n-----END DATA-----",
    "-----BEGIN DATA-----\nAQ#D\n-----END DATA-----",
    "-----BEGIN DATA-----\nAQID\n-----END OTHER-----",
    "-----BEGIN DATA\nAQID\n-----END DATA-----",
  ]) {
    assert.throws(() => decodePem(new TextEncoder().encode(input)), /invalid PEM/);
    assert.deepEqual(decodePem(new TextEncoder().encode("-----BEGIN DATA-----\nAQID\n-----END DATA-----")), new Uint8Array([1, 2, 3]));
  }
});
