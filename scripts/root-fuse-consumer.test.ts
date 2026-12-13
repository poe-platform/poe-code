import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("poe-code/safe-bash/shell");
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
