import { expect, it, onTestFinished, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, removeFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

it.each([
  ["/", "remove"], ["/", "cleanup"], ["/", "rename"],
  ["/shared/nested/", "remove"], ["/shared/nested/", "cleanup"], ["/shared/nested/", "rename"]
])("directory mutation under %s (%s) does not scan unrelated whiteouts", async (prefix, operation) => {
  const { fs, upper, lower } = fixture();
  const count = 1024, removals = 64, hidden = `${prefix}hidden`;
  await mkdirFusePath(lower, hidden, { recursive: true });
  for (let index = 0; index < count; index++) {
    await writeFuseFile(lower, `${hidden}/f${index}`, new Uint8Array());
    await removeFusePath(fs, `${hidden}/f${index}`);
  }
  for (let index = 0; index < removals; index++) await mkdirFusePath(upper, `${prefix}empty${index}`, { recursive: true });
  let visits = 0;
  const iterate = Set.prototype[Symbol.iterator];
  const spy = vi.spyOn(Set.prototype, Symbol.iterator).mockImplementation(function (this: Set<unknown>) {
    const iterator = iterate.call(this), next = iterator.next.bind(iterator);
    iterator.next = () => {
      const entry = next();
      if (!entry.done && typeof entry.value === "string" && entry.value.startsWith(`${hidden}/f`)) visits++;
      return entry;
    };
    return iterator;
  });
  const values = Map.prototype.values;
  const treeSpy = vi.spyOn(Map.prototype, "values").mockImplementation(function (this: Map<unknown, unknown>) {
    const iterator = values.call(this), next = iterator.next.bind(iterator);
    iterator.next = () => {
      const entry = next(), value: unknown = entry.value;
      if (!entry.done && value && typeof value === "object" && "path" in value
        && typeof value.path === "string" && value.path.startsWith(`${hidden}/f`)) visits++;
      return entry;
    };
    return iterator;
  });
  try {
    for (let index = 0; index < removals; index++) {
      const path = `${prefix}empty${index}`;
      if (operation === "rename") await renameFusePath(fs, path, `${prefix}moved${index}`);
      else if (operation === "cleanup") {
        const entry = await resolveFusePath(fs, path);
        const binding = entry.ancestors.at(-1)!;
        try { await (await fs.prepareTreeCleanup!(binding.parent, binding.name, entry.ino)).remove(); }
        finally { await entry.forget(); }
      } else await removeFusePath(fs, path, { recursive: true });
    }
  } finally { spy.mockRestore(); treeSpy.mockRestore(); }
  expect(await readFuseDirectory(fs, hidden)).toEqual([]);
  expect(await readFuseDirectory(lower, hidden)).toHaveLength(count);
  expect(visits).toBeLessThan(8 * (count + removals));
});

it.each(["remove", "rename"])("%s reclaims nested markers without touching a sibling with the same prefix", async operation => {
  const { fs, upper, lower } = fixture();
  for (const path of ["/a/nested", "/ab/nested", "/target/nested"]) {
    await mkdirFusePath(lower, path, { recursive: true });
    await mkdirFusePath(upper, path, { recursive: true });
    await writeFuseFile(lower, `${path}/hidden`, bytes("lower"));
    await removeFusePath(fs, `${path}/hidden`);
    await removeFusePath(fs, path, { recursive: true });
    await mkdirFusePath(fs, path);
  }
  await removeFusePath(fs, "/target/nested", { recursive: true });
  if (operation === "remove") await removeFusePath(fs, "/a", { recursive: true });
  else {
    await renameFusePath(fs, "/a", "/target");
    expect(await readFuseDirectory(fs, "/target/nested")).toEqual([]);
  }
  await mkdirFusePath(fs, "/a");
  expect(await readFuseDirectory(fs, "/a")).toEqual([]);
  expect(await readFuseDirectory(fs, "/ab/nested")).toEqual([]);
  expect(await readFuseFile(lower, "/a/nested/hidden")).toEqual(bytes("lower"));
  expect(await readFuseFile(lower, "/ab/nested/hidden")).toEqual(bytes("lower"));
});

it.each(["rmdir", "rename"] as const)("failed %s keeps descendant markers until a successful retry", async operation => {
  const { fs, upper, lower } = fixture();
  for (const path of ["/a", "/ab", "/target"]) {
    await mkdirFusePath(lower, path);
    await mkdirFusePath(upper, path);
    await writeFuseFile(lower, `${path}/hidden`, bytes("lower"));
    await removeFusePath(fs, `${path}/hidden`);
  }
  const spy = vi.spyOn(upper, operation).mockRejectedValueOnce(new FsError("EIO"));
  const mutate = () => operation === "rmdir"
    ? removeFusePath(fs, "/a", { recursive: true })
    : renameFusePath(fs, "/a", "/target");
  try { await expect(mutate()).rejects.toMatchObject({ code: "EIO" }); }
  finally { spy.mockRestore(); }
  for (const path of ["/a", "/ab", "/target"]) expect(await readFuseDirectory(fs, path)).toEqual([]);
  await mutate();
  await mkdirFusePath(fs, "/a");
  for (const path of ["/a", "/ab", "/target"]) {
    expect(await readFuseDirectory(fs, path)).toEqual([]);
    expect(await readFuseFile(lower, `${path}/hidden`)).toEqual(bytes("lower"));
  }
});
