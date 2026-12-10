import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import {
  mkdirFusePath,
  writeFuseFile,
  statFusePath,
  readFuseDirectory
} from "@poe-code/safe-fs/runtime-core";
import { resolvePair } from "./loader/pair.js";
import { discoverHarnesses } from "./discovery/discover.js";
import { runHarnessPair } from "./loader/run.js";
import { runHarnessCodegen } from "./codegen/emit-schemas.js";
import { assertReplayEquivalent } from "./testing/replay-equivalence.js";
import { FsError } from "@poe-code/safe-fs/contracts/errors";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#harness-platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform.js")>()),
  openDefaultFileSystem: host.open
}));
afterEach(() => vi.clearAllMocks());

it.each([false, true])(
  "uses the cwd for a relative replay temporary directory (borrowed=%s)",
  async (borrowed) => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/pairs", { recursive: true });
    await writeFuseFile(
      fs,
      "/pairs/review.md",
      new TextEncoder().encode("---\nkind: relative\n---\n")
    );
    await writeFuseFile(
      fs,
      "/pairs/review.ajs",
      new TextEncoder().encode(
        'import { now } from "time"; export default async (frontmatter) => await now();'
      )
    );
    host.open.mockImplementation(async () => ({ ...fs, destroy: async () => {} }));
    try {
      await assertReplayEquivalent("/pairs/review.md", () => ({}), {
        ...(borrowed ? { fs } : {}),
        temporaryDirectory: "relative-scratch"
      });
      expect(await readFuseDirectory(fs, `${process.cwd()}/relative-scratch`)).toEqual([]);
      await expect(statFusePath(fs, "/relative-scratch")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await fs.destroy();
    }
  }
);

it("reports replay cleanup failure after successful replay", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/pairs", { recursive: true });
  await writeFuseFile(fs, "/pairs/review.md", new TextEncoder().encode("---\nkind: replay\n---\n"));
  await writeFuseFile(
    fs,
    "/pairs/review.ajs",
    new TextEncoder().encode(
      'import { now } from "time"; export default async (frontmatter) => await now();'
    )
  );
  const failure = new FsError("EIO", { message: "unlink failed" });
  fs.unlink = async () => {
    throw failure;
  };
  try {
    await expect(
      assertReplayEquivalent("/pairs/review.md", () => ({}), { fs, temporaryDirectory: "/scratch" })
    ).rejects.toBe(failure);
  } finally {
    await fs.destroy();
  }
});

it("replays relative host pairs with their original metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  const root = `${process.cwd()}/replay-pair`;
  await mkdirFusePath(fs, root, { recursive: true });
  await writeFuseFile(
    fs,
    `${root}/review.md`,
    new TextEncoder().encode("---\nkind: relative\n---\n")
  );
  await writeFuseFile(
    fs,
    `${root}/review.ajs`,
    new TextEncoder().encode("export default async (frontmatter) => frontmatter.kind;")
  );
  const close = vi.fn(async () => {});
  host.open.mockImplementation(async () => ({ ...fs, destroy: close }));
  const modulesFor = vi.fn(() => ({}));
  try {
    await expect(
      assertReplayEquivalent("replay-pair/review.md", modulesFor, {
        temporaryDirectory: "/scratch"
      })
    ).resolves.toBeUndefined();
    expect(modulesFor.mock.calls.length).toBeGreaterThan(1);
    for (const call of modulesFor.mock.calls)
      expect(call).toEqual([
        expect.any(Object),
        expect.objectContaining({ filename: "replay-pair/review.md", dirname: "replay-pair" })
      ]);
    expect(close).toHaveBeenCalledTimes(host.open.mock.calls.length);
  } finally {
    await fs.destroy();
  }
});

it.each([false, true])(
  "closes only the default host used for pair resolution (borrowed=%s)",
  async (borrowed) => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/pairs/review", { recursive: true });
    await writeFuseFile(fs, "/pairs/review/review.md", new Uint8Array());
    await writeFuseFile(fs, "/pairs/review/review.ajs", new Uint8Array());
    const destroy = vi.spyOn(fs, "destroy");
    host.open.mockResolvedValue(fs);
    try {
      await expect(
        resolvePair("/pairs/review/review.md", borrowed ? fs : undefined)
      ).resolves.toMatchObject({ basename: "review" });
      expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
    } finally {
      await fs.destroy();
    }
  }
);

it.each(["discovery", "run", "codegen", "replay"])(
  "retires an owned host after %s fails without replacing the error",
  async (operation) => {
    const fs = createMemoryFuseFileSystem();
    const failure = new Error("lookup failed");
    fs.lookup = async () => {
      throw failure;
    };
    fs.getattr = async () => {
      throw failure;
    };
    const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
    host.open.mockResolvedValue(fs);
    try {
      const result =
        operation === "discovery"
          ? discoverHarnesses("/pairs")
          : operation === "run"
            ? runHarnessPair("/pairs/review.md", { modulesFor: () => ({}) })
            : operation === "codegen"
              ? runHarnessCodegen({ repoRoot: "/repo", templateDirectory: "/templates" })
              : assertReplayEquivalent("/pairs/review.md", () => ({}), {
                  temporaryDirectory: "/scratch"
                });
      await expect(result).rejects.toBe(failure);
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      destroy.mockRestore();
      await fs.destroy();
    }
  }
);

it("preserves relative path spellings when discovery owns the host", async () => {
  const fs = createMemoryFuseFileSystem();
  const root = `${process.cwd()}/relative-pairs/review`;
  await mkdirFusePath(fs, root, { recursive: true });
  await writeFuseFile(fs, `${root}/review.md`, new Uint8Array());
  await writeFuseFile(fs, `${root}/review.ajs`, new Uint8Array());
  host.open.mockResolvedValue(fs);
  try {
    await expect(discoverHarnesses("relative-pairs")).resolves.toEqual([
      {
        basename: "review",
        mdPath: "relative-pairs/review/review.md",
        ajsPath: "relative-pairs/review/review.ajs"
      }
    ]);
  } finally {
    await fs.destroy();
  }
});

it("preserves relative source metadata while reading through an owned host", async () => {
  const fs = createMemoryFuseFileSystem();
  const root = `${process.cwd()}/relative-pair`;
  await mkdirFusePath(fs, root, { recursive: true });
  await writeFuseFile(
    fs,
    `${root}/review.md`,
    new TextEncoder().encode("---\nkind: relative\n---\n")
  );
  await writeFuseFile(
    fs,
    `${root}/review.ajs`,
    new TextEncoder().encode("export default async (frontmatter) => frontmatter.kind;")
  );
  host.open.mockResolvedValue(fs);
  const modulesFor = vi.fn(() => ({}));
  try {
    await runHarnessPair("relative-pair/review.md", { modulesFor });
    expect(modulesFor).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ filename: "relative-pair/review.md", dirname: "relative-pair" })
    );
  } finally {
    await fs.destroy();
  }
});

it("preserves a replay failure when removing its temporary files also fails", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/pairs", { recursive: true });
  await writeFuseFile(fs, "/pairs/review.md", new TextEncoder().encode("---\nkind: replay\n---\n"));
  await writeFuseFile(
    fs,
    "/pairs/review.ajs",
    new TextEncoder().encode("export default async (frontmatter) => frontmatter.kind;")
  );
  const primary = new Error("module setup failed");
  const lookup = fs.lookup;
  let cleanup = false;
  fs.lookup = async (...args) => {
    if (cleanup) throw new FsError("EIO", { message: "cleanup failed" });
    return lookup(...args);
  };
  host.open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy");
  try {
    await expect(
      assertReplayEquivalent(
        "/pairs/review.md",
        () => {
          cleanup = true;
          throw primary;
        },
        { fs, temporaryDirectory: "/scratch" }
      )
    ).rejects.toBe(primary);
    expect(destroy).not.toHaveBeenCalled();
  } finally {
    await fs.destroy();
  }
});
