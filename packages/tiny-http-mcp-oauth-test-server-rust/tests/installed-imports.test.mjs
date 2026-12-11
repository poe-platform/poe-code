import { test } from "node:test";
import { assertInstalledImports } from "../../mcp-protocol-rust/scripts/assert-installed-imports.mjs";

test("emitted entries import with only declared runtime dependencies", () => {
  assertInstalledImports(new URL("../", import.meta.url), ["dist/index.js", "dist/http/client/index.js"]);
});
