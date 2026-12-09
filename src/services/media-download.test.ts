import { describe, expect, it } from "vitest";
import { createFs, readText } from "../../packages/config-mutations/testing/native.js";
import { readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { downloadToFile, MediaDownloadError } from "./media-download.js";

async function withObjectPrototypeCode<T>(code: string, callback: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, "code");
  Object.defineProperty(Object.prototype, "code", {
    configurable: true,
    value: code,
    writable: true
  });
  try {
    return await callback();
  } finally {
    if (descriptor) Object.defineProperty(Object.prototype, "code", descriptor);
    else delete (Object.prototype as { code?: unknown }).code;
  }
}

const outputPath = "/repo/generated/image.png";
const url = "https://cdn.example.test/generated.png";
const fetcher: typeof fetch = async () => new Response(new TextEncoder().encode("new-image"));

describe("downloadToFile", () => {
  it("classifies transport failures as media fetch errors", async () => {
    const error = await downloadToFile({
      url,
      outputPath,
      fs: await createFs(),
      fetcher: async () => {
        throw new TypeError("network unreachable");
      }
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(MediaDownloadError);
    expect(error).toMatchObject({ kind: "fetch" });
  });

  it("preserves an existing asset and removes partial staging after a write fails", async () => {
    const base = await createFs({ [outputPath]: "old-image" });
    const fs: FuseFileSystem = {
      ...base,
      write: async (...args) => {
        await base.write!(...args);
        throw new Error("media disk full");
      }
    };
    await withObjectPrototypeCode("EEXIST", async () => {
      await expect(downloadToFile({ url, outputPath, fs, fetcher })).rejects.toBeInstanceOf(
        MediaDownloadError
      );
    });
    expect(await readText(base, outputPath)).toBe("old-image");
    expect(
      (await readFuseDirectory(base, "/repo/generated")).map((entry) =>
        new TextDecoder().decode(entry.name)
      )
    ).toEqual(["image.png"]);
  });

  it("does not remove a colliding media temp symlink", async () => {
    const outsidePath = "/outside.tmp";
    const base = await createFs({ [outputPath]: "old-image", [outsidePath]: "outside-state\n" });
    let temporaryPath: string | undefined;
    const fs: FuseFileSystem = {
      ...base,
      create: async (parent, name, options) => {
        temporaryPath = `/repo/generated/${new TextDecoder().decode(name)}`;
        const link = await base.symlink!(parent, name, new TextEncoder().encode(outsidePath));
        await base.forget(link.ino, 1);
        return base.create!(parent, name, options);
      }
    };
    await expect(downloadToFile({ url, outputPath, fs, fetcher })).rejects.toBeInstanceOf(
      MediaDownloadError
    );
    expect(temporaryPath).toBeDefined();
    expect(await readText(base, outsidePath)).toBe("outside-state\n");
    expect((await statFusePath(base, temporaryPath!, { followFinal: false })).type).toBe("symlink");
    expect(await readText(base, outputPath)).toBe("old-image");
  });

  it("publishes the downloaded bytes and removes staging on success", async () => {
    const fs = await createFs({ [outputPath]: "old-image" });
    await downloadToFile({ url, outputPath, fs, fetcher });
    expect(await readText(fs, outputPath)).toBe("new-image");
    expect(
      (await readFuseDirectory(fs, "/repo/generated")).map((entry) =>
        new TextDecoder().decode(entry.name)
      )
    ).toEqual(["image.png"]);
  });
});
