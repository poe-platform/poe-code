import { expect, it } from "vitest";
import { FsError } from "../src/contracts/errors.js";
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

it("inverse directory moves retain the mapping for suffixes outside the original subtree", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/tree");
    await low.writeFile("/tree/file", "value");
    await low.symlink("..", "/tree/link");
    await bridge.rename("/tree", "/moved");
    await bridge.rename("/moved", "/tree");
    await bridge.mkdir("/moved");
    await low.mkdir("/moved");
    await low.writeFile("/moved/file", "lower value");
    await bridge.writeFile("/moved/file", "upper value");
    expect(await low.readFile("/tree/link/moved/file", "utf8")).toBe("lower value");
    expect(await bridge.readFile("/moved/file", "utf8")).toBe("upper value");
    // The original history maps /moved/file to /tree/file. Erasing both
    // inverse moves would instead authorize the recreated upper /moved/file.
    await expect(bridge.readFile("/tree/link/moved/file", "utf8")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(await bridge.readFile("/tree/link/tree/file", "utf8")).toBe("value");
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it("compacts inverse subtree moves without losing earlier moves or changing history on failure", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/tree/branch", { recursive: true });
    await low.writeFile("/tree/branch/file", "branch");
    await low.writeFile("/tree/file", "parent");
    await low.symlink(".", "/tree/branch/link");
    await bridge.rename("/tree", "/stage");
    await bridge.rename("/stage/branch", "/stage/changed");
    const rename = upper.rename!;
    upper.rename = async () => { throw new FsError("EACCES"); };
    try {
      await expect(bridge.rename("/stage/changed", "/stage/branch")).rejects.toMatchObject({ code: "EACCES" });
    } finally { upper.rename = rename; }
    expect(await bridge.readFile("/stage/changed/link/file", "utf8")).toBe("branch");
    expect(await bridge.readFile("/stage/changed/link/../file", "utf8")).toBe("parent");
    await bridge.rename("/stage/changed", "/stage/branch");
    await bridge.rename("/stage", "/final");
    expect(await bridge.readFile("/final/branch/link/file", "utf8")).toBe("branch");
    expect(await bridge.readFile("/final/branch/link/../file", "utf8")).toBe("parent");
    await bridge.unlink("/final/branch/file");
    await expect(bridge.readFile("/final/branch/link/file", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await low.readFile("/tree/branch/link/file", "utf8")).toBe("branch");
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it.each(["file", "dir", ".", "..", "/file"])("repeated directory renames with a link to %s keep relocation work bounded", async target => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/tree/dir", { recursive: true });
    await low.writeFile("/file", "value");
    await low.writeFile("/tree/file", "value");
    await low.writeFile("/tree/dir/file", "value");
    await low.symlink(target, "/tree/link");
    const count = 256;
    const suffix = target.endsWith("file") ? "" : target === ".." ? "/tree/file" : "/file";
    let path = "/tree", visits = 0, renameVisits: number, readVisits: number;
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
        const destination = index % 2 === 0 ? "/moved" : "/tree";
        await bridge.rename(path, destination);
        path = destination;
      }
      renameVisits = visits;
      visits = 0;
      expect(await bridge.readFile(path + "/link" + suffix, "utf8")).toBe("value");
      readVisits = visits;
    } finally { Array.prototype[Symbol.iterator] = entries; }
    expect(await low.readFile("/tree/link" + suffix, "utf8")).toBe("value");
    expect(renameVisits).toBeLessThanOrEqual(16 * count);
    expect(readVisits).toBeLessThanOrEqual(16);
    // Check an odd number of moves too, including suffixes outside the link target.
    await bridge.rename("/tree", "/moved");
    expect(await bridge.readFile("/moved/link" + (target === ".." ? "/file" : suffix), "utf8")).toBe("value");
    await low.unlink("/tree/link");
    await expect(bridge.readFile("/moved/link" + suffix, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});
