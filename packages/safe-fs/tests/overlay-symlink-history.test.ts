import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

it.each(["file", "dir", "."])("repeated renames of a relative link to %s keep relocation work bounded", async target => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/tree/dir", { recursive: true });
    await low.writeFile("/tree/file", "value");
    await low.writeFile("/tree/dir/file", "value");
    await low.symlink(target, "/tree/link");
    const suffix = target === "file" ? "" : "/file", count = 256;
    // Exercise both an empty history and one containing a real subtree move.
    for (const parent of ["/tree", "/moved"]) {
      if (parent === "/moved") await bridge.rename("/tree", parent);
      let visits = 0, path = `${parent}/link`, renameVisits: number, readVisits: number;
      const entries = Array.prototype[Symbol.iterator];
      Array.prototype[Symbol.iterator] = function (this: unknown[]) {
        const iterator = entries.call(this), next = iterator.next.bind(iterator);
        iterator.next = () => {
          const entry = next(), value: unknown = entry.value;
          if (!entry.done && value && typeof value === "object" && "source" in value
            && typeof value.source === "string" && "destination" in value
            && typeof value.destination === "string") visits++;
          return entry;
        };
        return iterator;
      };
      try {
        for (let index = 0; index < count; index++) {
          const destination = `${parent}/${index % 2 === 0 ? "renamed" : "link"}`;
          await bridge.rename(path, destination);
          path = destination;
        }
        renameVisits = visits;
        visits = 0;
        expect(await bridge.readFile(path + suffix, "utf8")).toBe("value");
        readVisits = visits;
      } finally { Array.prototype[Symbol.iterator] = entries; }
      expect(await low.readFile(`/tree/link${suffix}`, "utf8")).toBe("value");
      expect(renameVisits).toBeLessThanOrEqual(16 * count);
      expect(readVisits).toBeLessThanOrEqual(16);
    }
    // Keeping the history bounded must not discard the original lower proof.
    await low.unlink("/tree/link");
    await expect(bridge.readFile(`/moved/link${suffix}`, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});
