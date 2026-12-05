/** Incremental SHA-256 without importing checksum command registration. */
import {createHasher} from "./hash.js";

export const sha256 = /* @__PURE__ */ Object.assign(/* @__PURE__ */ createHasher("sha256"), {
  oid: /* @__PURE__ */ Uint8Array.of(6, 9, 96, 134, 72, 1, 101, 3, 4, 2, 1),
});
