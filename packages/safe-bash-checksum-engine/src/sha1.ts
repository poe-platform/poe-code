/** Incremental SHA-1 without importing checksum command registration. */
import {createHasher} from "./hash.js";

export const sha1 = /* @__PURE__ */ createHasher("sha1");
