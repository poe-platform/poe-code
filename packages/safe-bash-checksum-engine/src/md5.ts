/** Incremental MD5 for reference content identities, without command registration. */
import {createHasher} from "./hash.js";

export const md5 = /* @__PURE__ */ createHasher("md5");
