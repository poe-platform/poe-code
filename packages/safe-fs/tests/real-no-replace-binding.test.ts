import { beforeEach, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { RealFileSystem } from "../src/fs/real/index.js";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../../safe-bash/src/shell/shell.js";
import { lineEndingCommands } from "../../safe-bash/src/commands/line-endings/index.js";

vi.mock("node:fs/promises", async () => (await import("memfs")).fs.promises);
vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return { ...actual, ...(await import("memfs")).fs };
});

beforeEach(() => { vol.reset(); vol.fromJSON({ "/root/source": "original", "/root/destination": "winner" }); });

it("admits an explicitly bound primitive and passes resolved host operands", async () => {
  const renameNoReplace = vi.fn(async () => {});
  const fs = new RealFileSystem({ root: "/root", renameNoReplace });
  expect(fs.capabilities.atomicRenameNoReplace).toBe(true);
  const signal = new AbortController().signal;
  await fs.rename("/source", "/absent", { noReplace: true, signal });
  expect(renameNoReplace).toHaveBeenCalledExactlyOnceWith("/root/source", "/root/absent", { signal });
});

it.each(["EEXIST", "EXDEV", "ENOTSUP"])("propagates %s without falling back or leaking host paths", async code => {
  const renameNoReplace = vi.fn(async () => { throw Object.assign(new Error("/root/private"), { code }); });
  const fs = new RealFileSystem({ root: "/root", renameNoReplace });
  const error = await fs.rename("/source", "/destination", { noReplace: true }).catch(error => error);
  expect(error).toMatchObject({ code, path: "/source", dest: "/destination" });
  expect(error.cause).toBeUndefined();
  expect(error.message).not.toContain("/root");
  expect(await fs.readFile("/source")).toEqual(new TextEncoder().encode("original"));
  expect(await fs.readFile("/destination")).toEqual(new TextEncoder().encode("winner"));
});

it("retains ordinary rename and refuses unbound no-replace before resolution", async () => {
  const renameNoReplace = vi.fn();
  const fs = new RealFileSystem({ root: "/root", renameNoReplace });
  await fs.rename("/source", "/destination");
  expect(renameNoReplace).not.toHaveBeenCalled();
  expect(await fs.readFile("/destination")).toEqual(new TextEncoder().encode("original"));
  const unbound = new RealFileSystem("/missing-root");
  expect(unbound.capabilities.atomicRenameNoReplace).toBe(false);
  await expect(unbound.rename("/source", "/absent", { noReplace: true })).rejects.toMatchObject({ code: "ENOTSUP" });
});

it("refuses escaped paths and cancellation before calling the binding", async () => {
  vol.symlinkSync("/outside", "/root/escape");
  const renameNoReplace = vi.fn();
  const fs = new RealFileSystem({ root: "/root", renameNoReplace });
  await expect(fs.rename("/source", "/escape/file", { noReplace: true })).rejects.toMatchObject({ code: "EACCES" });
  const signal = AbortSignal.abort(new Error("cancel"));
  await expect(fs.rename("/source", "/absent", { noReplace: true, signal })).rejects.toBe(signal.reason);
  expect(renameNoReplace).not.toHaveBeenCalled();
});

for (const command of ["dos2unix", "unix2dos"]) {
  for (const profile of ["publish", "conflict", "unsupported"] as const) it(`${command} preserves native publication requirements: ${profile}`, async () => {
    const memory = new MemoryFileSystem();
    await memory.writeFile("/input", new TextEncoder().encode("a\r\nlast"));
    const fs = memory.fuse!;
    const publish = fs.publish!;
    const publication = vi.spyOn(fs, "publish").mockImplementation(async (...args) => {
      if (profile === "conflict") await memory.writeFile("/output", new TextEncoder().encode("competing output"));
      return publish(...args);
    });
    if (profile === "unsupported") delete fs.publish;
    const shell = new Shell({ fs }).use(lineEndingCommands());
    try {
      const result = await shell.exec(`${command} --newfile /input /output`);
      expect(await memory.readFile("/input")).toEqual(new TextEncoder().encode("a\r\nlast"));
      if (profile === "publish") {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(await memory.readFile("/output")).toEqual(new TextEncoder().encode(command === "dos2unix" ? "a\nlast" : "a\r\nlast"));
        expect(publication).toHaveBeenCalledOnce();
      } else {
        expect(result.exitCode).toBe(1);
        if (profile === "conflict") {
          expect(publication).toHaveBeenCalledOnce();
          expect(await memory.readFile("/output")).toEqual(new TextEncoder().encode("competing output"));
        } else {
          expect(publication).not.toHaveBeenCalled();
          await expect(memory.lstat("/output")).rejects.toMatchObject({ code: "ENOENT" });
        }
      }
      expect((await memory.readdir("/")).map(entry => entry.name).sort()).toEqual(profile === "unsupported" ? ["input"] : ["input", "output"]);
    } finally { await shell.dispose(); }
  });
}
