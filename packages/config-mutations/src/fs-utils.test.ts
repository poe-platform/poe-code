import { describe, expect, it, vi } from "vitest";
import { isNotFound, pathExists, readFileIfExists } from "./fs-utils.js";
import { createFs as seed } from "../../../tests/helpers/config-filesystem.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

async function createFs(overrides: Partial<FuseFileSystem>): Promise<FuseFileSystem> {
  const fs = await seed({ "/config.json": "" });
  return { ...fs, ...overrides };
}

describe("fs-utils", () => {
  it("does not treat inherited error codes as not-found errors", async () => {
    await withObjectPrototypeProperties({ code: "ENOENT" }, () => {
      expect(isNotFound(new Error("permission denied"))).toBe(false);
    });
  });

  it("does not hide read errors with inherited not-found codes", async () => {
    const fs = await createFs({
      read: vi.fn(async () => {
        throw new Error("read permission denied");
      })
    });

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(readFileIfExists(fs, "/config.json")).rejects.toThrow("read permission denied");
    });
  });

  it("does not hide stat errors with inherited not-found codes", async () => {
    const fs = await createFs({
      getattr: vi.fn(async () => {
        throw new Error("stat permission denied");
      })
    });

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(pathExists(fs, "/config.json")).rejects.toThrow("stat permission denied");
    });
  });
});
