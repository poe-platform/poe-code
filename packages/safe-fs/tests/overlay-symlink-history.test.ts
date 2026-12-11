import { expect, it } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

it("renames dangling lower symlinks while preserving their lower authority", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), high = createNodeFsBridge(upper);
  const overlay = createOverlayFuseFileSystem({ upper, lower }), bridge = createNodeFsBridge(overlay);
  try {
    await low.symlink("missing", "/source");
    await bridge.rename("/source", "/renamed");
    expect(await bridge.readlink("/renamed")).toBe("missing");
    await expect(bridge.lstat("/source")).rejects.toMatchObject({ code: "ENOENT" });
    await bridge.link("/renamed", "/alias");
    await high.writeFile("/missing", "upper");
    await expect(bridge.readFile("/renamed", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(bridge.readFile("/alias", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await low.writeFile("/missing", "lower");
    expect(await bridge.readFile("/renamed", "utf8")).toBe("upper");
    await bridge.unlink("/renamed");
    expect(await bridge.readFile("/alias", "utf8")).toBe("upper");
    await low.unlink("/source");
    await expect(bridge.readFile("/alias", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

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

it.each([2, 3, 5])("%s-name directory cycles retain mappings for suffixes outside the original subtree", async names => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/tree");
    await low.writeFile("/tree/file", "value");
    await low.symlink("..", "/tree/link");
    let path = "/tree";
    for (let index = 1; index <= names; index++) {
      const destination = index === names ? "/tree" : `/moved-${index}`;
      await bridge.rename(path, destination);
      path = destination;
    }
    for (let index = 1; index < names; index++) {
      const path = `/moved-${index}`;
      await bridge.mkdir(path);
      await low.mkdir(path);
      await low.writeFile(path + "/file", "lower value");
      await bridge.writeFile(path + "/file", "upper value");
      expect(await low.readFile("/tree/link" + path + "/file", "utf8")).toBe("lower value");
      expect(await bridge.readFile(path + "/file", "utf8")).toBe("upper value");
      // Every intermediate name still maps to /tree. Erasing the cycle
      // would incorrectly authorize the recreated upper file instead.
      await expect(bridge.readFile("/tree/link" + path + "/file", "utf8")).rejects.toMatchObject({ code: "ENOTSUP" });
    }
    expect(await bridge.readFile("/tree/link/tree/file", "utf8")).toBe("value");
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it("compacts subtree cycles without losing earlier moves or changing history on failure", async () => {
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
    await bridge.rename("/stage/changed", "/stage/third");
    const rename = upper.rename!;
    upper.rename = async () => { throw new FsError("EACCES"); };
    try {
      await expect(bridge.rename("/stage/third", "/stage/branch")).rejects.toMatchObject({ code: "EACCES" });
    } finally { upper.rename = rename; }
    expect(await bridge.readFile("/stage/third/link/file", "utf8")).toBe("branch");
    expect(await bridge.readFile("/stage/third/link/../file", "utf8")).toBe("parent");
    await bridge.rename("/stage/third", "/stage/branch");
    await bridge.rename("/stage", "/final");
    expect(await bridge.readFile("/final/branch/link/file", "utf8")).toBe("branch");
    expect(await bridge.readFile("/final/branch/link/../file", "utf8")).toBe("parent");
    await bridge.unlink("/final/branch/file");
    await expect(bridge.readFile("/final/branch/link/file", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await low.readFile("/tree/branch/link/file", "utf8")).toBe("branch");
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it.each([2, 3, 5].flatMap(names => ["file", "dir", ".", "..", "/file"].map(target => ({ names, target }))))(
  "$names-name directory cycles with a link to $target keep relocation work bounded", async ({ names, target }) => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/tree/dir", { recursive: true });
    await low.writeFile("/file", "value");
    await low.writeFile("/tree/file", "value");
    await low.writeFile("/tree/dir/file", "value");
    await low.symlink(target, "/tree/link");
    const count = Math.ceil(256 / names) * names;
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
        const next = (index + 1) % names;
        const destination = next === 0 ? "/tree" : `/moved-${next}`;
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
    // Check an incomplete cycle too, including suffixes outside the link target.
    await bridge.rename("/tree", "/moved");
    expect(await bridge.readFile("/moved/link" + (target === ".." ? "/file" : suffix), "utf8")).toBe("value");
    await low.unlink("/tree/link");
    await expect(bridge.readFile("/moved/link" + suffix, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it.each(["file", "dir", ".", "..", "../..", "/file"])(
  "nested directory cycles with a link to %s keep relocation work bounded", async target => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/outer/tree/dir", { recursive: true });
    await low.writeFile("/file", "value");
    await low.writeFile("/outer/tree/file", "value");
    await low.writeFile("/outer/tree/dir/file", "value");
    await low.symlink(target, "/outer/tree/link");
    const suffix = target.endsWith("file") ? "" : target === ".." ? "/tree/file"
      : target === "../.." ? "/outer/tree/file" : "/file";
    const count = 256;
    let visits = 0, renameVisits: number, readVisits: number;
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
      for (let index = 0; index < count / 4; index++) {
        await bridge.rename("/outer/tree", "/outer/moved");
        await bridge.rename("/outer", "/else");
        await bridge.rename("/else/moved", "/else/tree");
        await bridge.rename("/else", "/outer");
      }
      renameVisits = visits;
      visits = 0;
      expect(await bridge.readFile("/outer/tree/link" + suffix, "utf8")).toBe("value");
      readVisits = visits;
    } finally { Array.prototype[Symbol.iterator] = entries; }
    expect(await low.readFile("/outer/tree/link" + suffix, "utf8")).toBe("value");
    expect(renameVisits).toBeLessThanOrEqual(16 * count);
    expect(readVisits).toBeLessThanOrEqual(16);
    const rename = upper.rename!;
    upper.rename = async () => { throw new FsError("EACCES"); };
    try {
      await expect(bridge.rename("/outer", "/failed")).rejects.toMatchObject({ code: "EACCES" });
    } finally { upper.rename = rename; }
    expect(await bridge.readFile("/outer/tree/link" + suffix, "utf8")).toBe("value");
    await low.unlink("/outer/tree/link");
    await expect(bridge.readFile("/outer/tree/link" + suffix, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it("nested cycles preserve mappings for external suffix operands", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir("/outer/tree", { recursive: true });
    await low.writeFile("/outer/tree/file", "value");
    await low.symlink("../..", "/outer/tree/link");
    for (let index = 0; index < 3; index++) {
      await bridge.rename("/outer/tree", "/outer/moved");
      await bridge.rename("/outer", "/else");
      await bridge.rename("/else/moved", "/else/tree");
      await bridge.rename("/else", "/outer");
    }
    for (const path of ["/outer/moved", "/else", "/else/moved", "/else/tree"]) {
      await bridge.mkdir(path, { recursive: true });
      await low.mkdir(path, { recursive: true });
      await low.writeFile(path + "/file", "lower value");
      await bridge.writeFile(path + "/file", "upper value");
      expect(await low.readFile("/outer/tree/link" + path + "/file", "utf8")).toBe("lower value");
      expect(await bridge.readFile(path + "/file", "utf8")).toBe("upper value");
      await expect(bridge.readFile("/outer/tree/link" + path + "/file", "utf8")).rejects.toMatchObject({ code: "ENOTSUP" });
    }
    expect(await bridge.readFile("/outer/tree/link/outer/tree/file", "utf8")).toBe("value");
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it.each(["", "/parent"])("distinct directory moves under '%s' avoid cubic compaction work", async parent => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const low = createNodeFsBridge(lower), overlay = createOverlayFuseFileSystem({ upper, lower });
  const bridge = createNodeFsBridge(overlay);
  try {
    await low.mkdir(`${parent}/tree`, { recursive: true });
    await low.writeFile(`${parent}/tree/file`, "value");
    await low.symlink("file", `${parent}/tree/link`);
    const count = 128;
    let path = `${parent}/tree`, comparisons = 0;
    const find = Array.prototype.find;
    Array.prototype.find = function (this: unknown[], predicate: (value: unknown, index: number, array: unknown[]) => unknown, thisArg?: unknown) {
      return find.call(this, (value: unknown, index, array) => {
        if (value && typeof value === "object" && "source" in value
          && typeof value.source === "string" && "destination" in value
          && typeof value.destination === "string") comparisons++;
        return predicate.call(thisArg, value, index, array);
      });
    };
    try {
      for (let index = 0; index < count; index++) {
        const destination = `${parent}/moved-${index}`;
        await bridge.rename(path, destination);
        path = destination;
      }
    } finally { Array.prototype.find = find; }
    expect(await bridge.readFile(path + "/link", "utf8")).toBe("value");
    expect(await low.readFile(`${parent}/tree/link`, "utf8")).toBe("value");
    expect(comparisons).toBeLessThanOrEqual(16 * count * count);
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});
