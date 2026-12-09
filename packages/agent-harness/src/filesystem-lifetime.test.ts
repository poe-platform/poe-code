import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { resolvePair } from "./loader/pair.js";
import { discoverHarnesses } from "./discovery/discover.js";
import { runHarnessPair } from "./loader/run.js";
import { runHarnessCodegen } from "./codegen/emit-schemas.js";
import { assertReplayEquivalent } from "./testing/replay-equivalence.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#harness-platform", async importOriginal => ({
  ...await importOriginal<typeof import("./platform.js")>(),
  openDefaultFileSystem: host.open
}));
afterEach(() => vi.clearAllMocks());

it.each([false, true])("closes only the default host used for pair resolution (borrowed=%s)", async borrowed => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/pairs/review", { recursive: true });
  await writeFuseFile(fs, "/pairs/review/review.md", new Uint8Array());
  await writeFuseFile(fs, "/pairs/review/review.ajs", new Uint8Array());
  const destroy = vi.spyOn(fs, "destroy");
  host.open.mockResolvedValue(fs);
  try {
    await expect(resolvePair("/pairs/review/review.md", borrowed ? fs : undefined)).resolves.toMatchObject({ basename: "review" });
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  } finally { await fs.destroy(); }
});

it.each(["discovery", "run", "codegen", "replay"])("retires an owned host after %s fails without replacing the error", async operation => {
  const fs = createMemoryFuseFileSystem();
  const failure = new Error("lookup failed");
  fs.getattr = async () => { throw failure; };
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  host.open.mockResolvedValue(fs);
  try {
    const result = operation === "discovery" ? discoverHarnesses("/pairs")
      : operation === "run" ? runHarnessPair("/pairs/review.md", { modulesFor: () => ({}) })
      : operation === "codegen" ? runHarnessCodegen({ repoRoot: "/repo", templateDirectory: "/templates" })
      : assertReplayEquivalent("/pairs/review.md", () => ({}), { temporaryDirectory: "/scratch" });
    await expect(result).rejects.toBe(failure);
    expect(destroy).toHaveBeenCalledOnce();
  } finally { destroy.mockRestore(); await fs.destroy(); }
});

it("preserves relative path spellings when discovery owns the host", async () => {
  const fs = createMemoryFuseFileSystem();
  const root = `${process.cwd()}/relative-pairs/review`;
  await mkdirFusePath(fs, root, { recursive: true });
  await writeFuseFile(fs, `${root}/review.md`, new Uint8Array());
  await writeFuseFile(fs, `${root}/review.ajs`, new Uint8Array());
  host.open.mockResolvedValue(fs);
  try {
    await expect(discoverHarnesses("relative-pairs")).resolves.toEqual([{
      basename: "review", mdPath: "relative-pairs/review/review.md", ajsPath: "relative-pairs/review/review.ajs"
    }]);
  } finally { await fs.destroy(); }
});

it("preserves relative source metadata while reading through an owned host", async () => {
  const fs = createMemoryFuseFileSystem();
  const root = `${process.cwd()}/relative-pair`;
  await mkdirFusePath(fs, root, { recursive: true });
  await writeFuseFile(fs, `${root}/review.md`, new TextEncoder().encode("---\nkind: relative\n---\n"));
  await writeFuseFile(fs, `${root}/review.ajs`, new TextEncoder().encode("export default async (frontmatter) => frontmatter.kind;"));
  host.open.mockResolvedValue(fs);
  const modulesFor = vi.fn(() => ({}));
  try {
    await runHarnessPair("relative-pair/review.md", { modulesFor });
    expect(modulesFor).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ filename: "relative-pair/review.md", dirname: "relative-pair" }));
  } finally { await fs.destroy(); }
});
