import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { vi } from "vitest";

// Cover the producer before the command adopts its published dependency.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdftk/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
await import("../packages/safe-bash-command-pdftk/src/stamp-clipping.test.js");
