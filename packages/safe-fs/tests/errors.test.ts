import { writeFuseFile, readFuseFile, symlinkFusePath, resolveFuseParent } from "../src/core.js";
import { expect, it } from "vitest";
import { FsError, isErrnoCode, isFsError, toFsError } from "../src/contracts/errors.js";

it("preserves explicit stale filesystem authority without conflating generic conflicts", () => {
  const original = { code: "ESTALE", syscall: "lookup" };
  const error = toFsError(original);
  expect(isErrnoCode("ESTALE")).toBe(true);
  expect(error).toMatchObject({ code: "ESTALE", syscall: "lookup", cause: original });
  expect(error.message).toBe("ESTALE: stale file handle, lookup");
  expect(isFsError(error, "ESTALE")).toBe(true);
  expect(toFsError(error)).toBe(error);
  expect(toFsError({ code: "ECONFLICT" }).code).toBe("EIO");
});

it("preserves a genuine nonseekable-descriptor error", () => {
  const original = { code: "ESPIPE", syscall: "lseek", path: "/pipe" };
  const error = toFsError(original);
  expect(isErrnoCode("ESPIPE")).toBe(true);
  expect(error).toMatchObject({ code: "ESPIPE", syscall: "lseek", path: "/pipe", cause: original });
});

it("constructs illegal-seek errors without changing their canonical identity", () => {
  const error = new FsError("ESPIPE", { syscall: "lseek", path: "/pipe" });
  expect(error.message).toBe("ESPIPE: illegal seek, lseek '/pipe'");
  expect(toFsError(error)).toBe(error);
});

it("supports >85 character legal paths and enforces 255-byte limits without global Buffer", async () => {
  const { createMemoryFuseFileSystem } = await import("../src/fs/memory/index.js");
  const { createDeviceFuseFileSystem } = await import("../src/fs/devices/index.js");
  const savedBuffer = globalThis.Buffer;
  // @ts-expect-error simulate browser runtime without global Buffer
  delete globalThis.Buffer;
  try {
    const mem = createMemoryFuseFileSystem();
    const devFs = createDeviceFuseFileSystem(mem);
    const legal86 = "/" + "a".repeat(86);
    await writeFuseFile(devFs, legal86, Uint8Array.of(1));
    expect(await readFuseFile(devFs, legal86)).toEqual(Uint8Array.of(1));
    const symlink86 = "/" + "b".repeat(86);
    await symlinkFusePath(devFs, legal86, symlink86);
    expect(await readFuseFile(devFs, symlink86)).toEqual(Uint8Array.of(1));
    const tooLongAscii = "/" + "a".repeat(256);
    await expect(writeFuseFile(devFs, tooLongAscii, Uint8Array.of(1))).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    const tooLongMultibyte = "/" + "€".repeat(86); // 86 * 3 = 258 bytes
    await expect(writeFuseFile(devFs, tooLongMultibyte, Uint8Array.of(1))).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    const parent = await resolveFuseParent(mem, "/" + "m".repeat(86));
    expect(parent.name).toEqual(new TextEncoder().encode("m".repeat(86)));
    await parent.forget();
    await devFs.destroy();
    await mem.destroy();
  } finally {
    globalThis.Buffer = savedBuffer;
  }
});

it("recognizes FsError instances across separate module realms via symbol brand", () => {
  const foreign = Object.assign(new Error("ENOENT: no such file or directory"), {
    name: "FsError",
    code: "ENOENT",
    errno: -2,
    [Symbol.for("@poe-code/safe-fs.FsError")]: true,
  });
  expect(foreign instanceof FsError).toBe(true);
  expect(isFsError(foreign, "ENOENT")).toBe(true);
  expect(isFsError(foreign, "EACCES")).toBe(false);
});

it("keeps subclass checks specific while recognizing the base error across bundles", () => {
  class QuotaError extends FsError {}
  class OtherError extends FsError {}
  class ChildQuotaError extends QuotaError {}
  const ordinary = new FsError("ENOENT");
  const quota = new QuotaError("EFBIG");
  const child = new ChildQuotaError("EFBIG");
  const foreign = Object.assign(new Error("foreign"), { code: "ENOENT", [Symbol.for("@poe-code/safe-fs.FsError")]: true });
  expect(ordinary instanceof QuotaError).toBe(false);
  expect(quota instanceof OtherError).toBe(false);
  expect(foreign instanceof QuotaError).toBe(false);
  expect(quota instanceof QuotaError).toBe(true);
  expect(child instanceof QuotaError).toBe(true);
  expect(quota instanceof FsError).toBe(true);
  expect(foreign instanceof FsError).toBe(true);
});
