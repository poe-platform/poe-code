import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "./table-text/internal.js";

test("comparison accepts a byte case table without changing input bytes", () => {
 const lower = Uint8Array.from({ length: 256 }, (_, byte) => byte);
 lower[0xc9] = 0xe9;
 const upper = Uint8Array.of(0xc9), accented = Uint8Array.of(0xe9);
 assert.equal(compare(upper, accented, lower), 0);
 assert.equal(compare(upper, accented), -32);
 assert.equal(compare(upper, accented, true), -32);
 assert.equal(compare(Uint8Array.of(65), Uint8Array.of(97), true), 0);
 assert.equal(compare(upper, Uint8Array.of(0xe9, 0), lower), -1);
 assert.deepEqual(upper, Uint8Array.of(0xc9));
 assert.deepEqual(accented, Uint8Array.of(0xe9));
});
