import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createS3FuseFileSystem, MockS3Client } from "@poe-code/safe-fs/fs/s3";
import { loadMarkdownDocument } from "./document.js";

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#markdown-reader-filesystem", () => ({ openDefaultFileSystem: open }));
afterEach(() => { open.mockReset(); });

it.each(["success", "read failure", "parse failure"] as const)("closes its owned native host core after %s", async outcome => {
  const fs = createMemoryFuseFileSystem();
  if (outcome !== "read failure") await writeFuseFile(fs, "/guide.md", new TextEncoder().encode(
    outcome === "parse failure" ? "---\ntitle: demo: broken\n---\n# Guide" : "# Guide\nHello"));
  const destroy = vi.spyOn(fs, "destroy");
  open.mockResolvedValue(fs);
  const result = loadMarkdownDocument("/guide.md");
  if (outcome === "success") await expect(result).resolves.toMatchObject({ source: "# Guide\nHello" });
  else await expect(result).rejects.toThrow();
  expect(open).toHaveBeenCalledWith("/");
  expect(destroy).toHaveBeenCalledOnce();
});

it("borrows injected cores and leaves them usable for subsequent reads", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/guide.md", new TextEncoder().encode("# Guide\nHello"));
  const destroy = vi.spyOn(fs, "destroy");
  try {
    for (let i = 0; i < 2; i++) await expect(loadMarkdownDocument("/guide.md", { fs })).resolves.toMatchObject({ source: "# Guide\nHello" });
    expect(open).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});

it("reads an injected sequential S3 document without requiring positioned reads", async () => {
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: new MockS3Client({ buckets: ["bucket"] }) });
  try {
    await writeFuseFile(fs, "/guide.md", new TextEncoder().encode("# Remote\nHello"));
    await expect(loadMarkdownDocument("/guide.md", { fs })).resolves.toMatchObject({ source: "# Remote\nHello" });
    expect(open).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});
