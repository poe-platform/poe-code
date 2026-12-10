import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { createAtomicFileSystemConformance } from "@poe-platform/safe-fs/testing/atomic";

const cases = createAtomicFileSystemConformance({
  createFixture() {
    const fs = createMemoryFuseFileSystem();
    return { fs, root: "/", dispose: () => fs.destroy() };
  },
  includeSymlinks: true,
});
if (!cases.length) throw new Error("Atomic filesystem conformance has no cases");
for (const entry of cases) await entry.run();
