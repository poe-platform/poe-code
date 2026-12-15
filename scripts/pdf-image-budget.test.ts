import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
const commandUrl = new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftoppmCommand } = await import("../packages/safe-bash-command-pdftoppm/src/index.js");

it("renders three image placements with finite shared admission and preserves output on rejection", async () => {
  const input = new Uint8Array(readFileSync(new URL("../packages/pdf-ast/src/fixtures/image-placement-budget.pdf", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  const opened = vi.spyOn(fs, "open"), created = vi.spyOn(fs, "create");
  const snapshots = vi.spyOn(fs, "openSnapshot");
  const anonymous = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
  const directories = vi.spyOn(fs, "opendir"), releasedDirectories = vi.spyOn(fs, "releasedir");
  await writeFuseFile(fs, "/input.pdf", input);
  await writeFuseFile(fs, "/page.png", new TextEncoder().encode("KEEP"));
  const argumentValues = createCommandArguments(["-r", "72", "-png", "-singlefile", "input.pdf", "page"]);
  // Reject both before the first publication and after a successful one, then recover.
  for (const limit of [2, 32, 2, 32]) {
    let live = 0, peak = 0;
    const before = await readFuseFile(fs, "/page.png");
    const running = createPdftoppmCommand().execute({
      command: "pdftoppm", args: argumentValues.args, argumentValues, fs, cwd: "/", env: { TMPDIR: "/scratch" },
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() { throw new Error("Unexpected stdout"); } },
      stderr: { async write() { throw new Error("Unexpected stderr"); } },
      memoryBudget: { reserve(bytes) {
        if (live + bytes > limit * 1024 * 1024) throw new Error("image placement memory limit");
        live += bytes; peak = Math.max(peak, live);
        return () => { live -= bytes; expect(live).toBeGreaterThanOrEqual(0); };
      } },
    });
    if (limit === 2) {
      await expect(running).rejects.toThrow("image placement memory limit");
      expect(await readFuseFile(fs, "/page.png")).toEqual(before);
    } else {
      expect((await running).exitCode).toBe(0);
      const output = await readFuseFile(fs, "/page.png");
      // Recorded successful PNG for this fixture; accounting must not change rendering.
      expect(createHash("sha256").update(output).digest("hex")).toBe("b54389460a09345b63a11361e29ef4a7c3bc5e3c38e10b632d37552fcf4434de");
    }
    expect(peak).toBeGreaterThan(0);
    expect(live).toBe(0);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(released.mock.calls.length).toBe(opened.mock.calls.length + snapshots.mock.calls.length + created.mock.calls.length + anonymous.mock.calls.length);
    expect(releasedDirectories.mock.calls.length).toBe(directories.mock.calls.length);
  }
  await fs.destroy();
});
