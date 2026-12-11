import { portableEntries } from "./workerd-package.fixture.js";
portableEntries(["@poe-code/image-ast"], ["packages/image-ast/src/index.ts"]);

import { build } from "esbuild";
import { it } from "vitest";
it("the default image bundle has no Node builtins", async () => {
  await build({ entryPoints: ["packages/image-ast/dist/index.js"], bundle: true, platform: "browser", format: "esm", write: false });
});
