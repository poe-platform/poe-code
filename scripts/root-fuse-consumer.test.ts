import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("poe-code/safe-bash/shell");
  vi.doUnmock("poe-code/safe-js/core");
  vi.doUnmock("poe-code/config");
  vi.resetModules();
});

it("uses the root shell with the canonical filesystem and retains caller ownership", async () => {
  await expect(import("./fixtures/root-fuse-consumer.mts")).resolves.toBeDefined();
});

it("rejects a shell that cannot use the consumer's FUSE filesystem and disposes it", async () => {
  const dispose = vi.fn(async () => {});
  vi.doMock("poe-code/safe-bash/shell", () => ({
    Shell: class {
      exec = async () => ({ exitCode: 1, stdout: "", stderr: "foreign filesystem" });
      dispose = dispose;
    }
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("foreign filesystem");
  expect(dispose).toHaveBeenCalledOnce();
});

it("rejects a shell that reports success without writing to the shared filesystem", async () => {
  const dispose = vi.fn(async () => {});
  vi.doMock("poe-code/safe-bash/shell", () => ({
    Shell: class {
      exec = async () => ({ exitCode: 0, stdout: "", stderr: "" });
      dispose = dispose;
    }
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toMatchObject({ code: "ENOENT" });
  expect(dispose).toHaveBeenCalledOnce();
});

it("rejects SafeJS execution failures against the consumer's FUSE filesystem", async () => {
  vi.doMock("poe-code/safe-js/core", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/safe-js/core")>(),
    run: async () => ({ ok: false, error: { message: "foreign filesystem" } })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("foreign filesystem");
});

it("rejects SafeJS success without writing to the shared filesystem", async () => {
  vi.doMock("poe-code/safe-js/core", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/safe-js/core")>(),
    run: async () => ({ ok: true, returnValue: "FUSE consumer" })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects configuration reads that ignore the shared filesystem", async () => {
  vi.doMock("poe-code/config", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/config")>(),
    createConfigStore: () => ({ scope: () => ({ get: async () => "wrong value" }) })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Root configuration could not read public SafeFS");
});

it("rejects configuration writes that report success without updating the shared filesystem", async () => {
  vi.doMock("poe-code/config", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/config")>(),
    createConfigStore: () => ({ scope: () => ({
      get: async () => "FUSE consumer",
      set: async () => {}
    }) })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Root configuration did not write to public SafeFS");
});
