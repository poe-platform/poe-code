import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";

it("advertises the PAM decoder supported by image2", () => {
  assert.ok(image2Ast().supportedVideoCodecs.includes("pam"));
});
