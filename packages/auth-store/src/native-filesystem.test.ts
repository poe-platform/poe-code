import { it, expect, vi, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { EncryptedFileStore } from "./encrypted-file-store.js";
import { KeychainStore } from "./keychain-store.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@poe-platform/safe-fs/fs/real", () => ({ openRealFuseFileSystem: host.open }));
const identity = () => ({ hostname: "native-host", username: "native-user" });

it("borrows native credential storage across lock, encrypted rotation and deletion", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const destroy = vi.spyOn(fs, "destroy");
  const store = new EncryptedFileStore({ fs, filePath: "/secrets/auth.enc", salt: "native", getMachineIdentity: identity });
  expect(await store.get()).toBeNull();
  await store.withLock(async () => { await store.set("private 🔑"); });
  expect(await store.get()).toBe("private 🔑");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/secrets/auth.enc"))).not.toContain("private");
  expect((await statFusePath(fs, "/secrets/auth.enc")).mode & 0o777).toBe(0o600);
  expect(await readFuseDirectory(fs, "/secrets/auth.enc.lock")).toEqual([]);
  await store.delete();
  expect(await store.get()).toBeNull();
  expect(destroy).not.toHaveBeenCalled();
});

it.each(["get", "set", "delete", "lock", "keychain"])("drains the owned host filesystem after %s", async operation => {
  const fs = createMemoryFuseFileSystem(), destroy = vi.spyOn(fs, "destroy");
  onTestFinished(() => fs.destroy());
  host.open.mockResolvedValueOnce(fs);
  const store = new EncryptedFileStore({ filePath: "/secret.enc", salt: "native", getMachineIdentity: identity });
  if (operation === "set") await store.set("private");
  else if (operation === "get") expect(await store.get()).toBeNull();
  else if (operation === "delete") await store.delete();
  else if (operation === "lock") expect(await store.withLock(async () => "locked")).toBe("locked");
  else expect(await new KeychainStore({ service: "native", account: "native", lock: { directory: "/locks" } }).withLock(async () => "locked")).toBe("locked");
  expect(host.open).toHaveBeenLastCalledWith("/");
  expect(destroy).toHaveBeenCalledOnce();
});

it("drains owned storage after failure without hiding the operation error", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const failure = new Error("native lookup failure"), cleanup = new Error("native cleanup failure");
  const destroy = vi.fn(async () => { await fs.destroy(); throw cleanup; });
  host.open.mockResolvedValueOnce({ ...fs, lookup: async () => { throw failure; }, destroy });
  const store = new EncryptedFileStore({ filePath: "/secrets/auth.enc", salt: "native" });
  await expect(store.get()).rejects.toBe(failure);
  expect(destroy).toHaveBeenCalledOnce();
});

it("reports an owned cleanup failure after a successful credential read", async () => {
  const fs = createMemoryFuseFileSystem(), failure = new Error("native close failure");
  onTestFinished(() => fs.destroy());
  host.open.mockResolvedValueOnce({ ...fs, destroy: async () => { await fs.destroy(); throw failure; } });
  await expect(new EncryptedFileStore({ filePath: "/secrets/auth.enc", salt: "native" }).get()).rejects.toBe(failure);
});

it.each(["file", "keychain"])("captures %s lock cancellation before opening owned storage", async kind => {
  const fs = createMemoryFuseFileSystem(), entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  onTestFinished(() => fs.destroy());
  host.open.mockImplementationOnce(async () => { entered.resolve(); await resume.promise; return fs; });
  const store = kind === "file" ? new EncryptedFileStore({ filePath: "/secrets/auth.enc", salt: "native" })
    : new KeychainStore({ service: "native", account: "native", lock: { directory: "/locks" } });
  const controller = new AbortController(), reason = new Error("original lock cancellation"), options = { signal: controller.signal };
  const operation = vi.fn(async () => {}), observed = store.withLock(operation, options).catch(error => error);
  try {
    await entered.promise;
    controller.abort(reason); options.signal = new AbortController().signal; resume.resolve();
    expect(await observed).toBe(reason);
    expect(operation).not.toHaveBeenCalled();
  } finally { resume.resolve(); await observed; }
});
