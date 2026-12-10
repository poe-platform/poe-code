import { constants } from "node:os";
import { expect, test, vi } from "vitest";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { PythonFileSystem } from "../src/python/filesystem.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

test.each([0, 0o700, 0o755, 0o777])("Python mkdir preserves guest mode %s despite the host mask", async mode => {
  let current = nativeRealStat({ ino: 2n, mode: 0o040000 });
  const binding = {
    ...nativeRealBinding(),
    realMkdir: vi.fn(async (_parent: number, _name: Uint8Array, requested: number) => {
      current = { ...current, mode: 0o040000 | requested & ~0o077 };
      return { errno: 0, fd: 11, stat: current };
    }),
    realSetattr: vi.fn(async (_fd: number, attributes: { mode?: number }) => {
      current = { ...current, mode: 0o040000 | attributes.mode! };
      return { errno: 0, stat: current };
    }),
  };
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? nativeRealStat() : current }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  const python = new PythonFileSystem(fs, { cwd: "/" });
  try {
    await python.dispatch({ op: "mkdir", args: ["/directory", { mode, exactMode: true }] });
    expect(current.mode & 0o777).toBe(mode);
    expect(binding.realClose.mock.calls.filter(([fd]) => fd === 11)).toHaveLength(1);
  } finally { await python.close(); await fs.destroy(); }
});

test("exact mkdir refuses an unsupported mode restoration before native creation", async () => {
  const binding = { ...nativeRealBinding(), realMkdir: vi.fn(async () => ({ errno: constants.errno.ENOTSUP })) };
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  const python = new PythonFileSystem(fs, { cwd: "/" });
  try {
    await expect(python.dispatch({ op: "mkdir", args: ["/directory", { mode: 0o777, exactMode: true }] })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(binding.realMkdir).not.toHaveBeenCalled();
    await expect(mkdirFusePath(fs, "/ordinary", { mode: 0o777 })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(binding.realMkdir).toHaveBeenCalledOnce();
  } finally { await python.close(); await fs.destroy(); }
});
