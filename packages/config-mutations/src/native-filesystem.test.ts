import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import {
  mkdirFusePath,
  readFuseDirectory,
  readFuseFile,
  statFusePath,
  symlinkFusePath,
  writeFuseFile
} from "@poe-platform/safe-fs/runtime-core";
import { configMutation, fileMutation, runMutations } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/home/test", { recursive: true });
  return fs;
}
it("merges and publishes config on native storage while preserving unrelated fields", async () => {
  const fs = await fixture();
  await writeFuseFile(
    fs,
    "/home/test/config.json",
    new TextEncoder().encode('{"existing":{"keep":1}}')
  );
  const result = await runMutations(
    [configMutation.merge({ target: "~/config.json", value: { existing: { added: 2 } } })],
    { fs, homeDir: "/home/test" }
  );
  expect(result.changed).toBe(true);
  expect(
    JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/test/config.json")))
  ).toEqual({ existing: { keep: 1, added: 2 } });
  expect(
    (await readFuseDirectory(fs, "/home/test")).map((entry) => new TextDecoder().decode(entry.name))
  ).toEqual(["config.json"]);
});
it("refuses config writes through a symlinked parent", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/outside");
  await symlinkFusePath(fs, "/outside", "/home/test/linked");
  await expect(
    runMutations(
      [configMutation.merge({ target: "~/linked/config.json", value: { secret: "private" } })],
      { fs, homeDir: "/home/test" }
    )
  ).rejects.toThrow(/symbolic link/i);
  expect(await readFuseDirectory(fs, "/outside")).toEqual([]);
});
it("keeps the original config and removes a partial publication after native write failure", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/home/test/config.json", new TextEncoder().encode('{"keep":1}'));
  const write = fs.write!.bind(fs);
  vi.spyOn(fs, "write").mockImplementation(async (ino, fh, offset, bytes, options) => {
    await write(ino, fh, offset, bytes.slice(0, 3), options);
    throw new Error("quota reached");
  });
  await expect(
    runMutations([configMutation.merge({ target: "~/config.json", value: { added: 2 } })], {
      fs,
      homeDir: "/home/test"
    })
  ).rejects.toThrow("quota reached");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/home/test/config.json"))).toBe(
    '{"keep":1}'
  );
  expect(
    (await readFuseDirectory(fs, "/home/test")).map((entry) => new TextDecoder().decode(entry.name))
  ).toEqual(["config.json"]);
});
it("applies permissions and removes only empty directories unless forced", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/home/test/skills");
  await writeFuseFile(fs, "/home/test/skills/user.txt", new TextEncoder().encode("keep"));
  await runMutations(
    [
      fileMutation.chmod({ target: "~/skills/user.txt", mode: 0o600 }),
      fileMutation.removeDirectory({ path: "~/skills" })
    ],
    { fs, homeDir: "/home/test" }
  );
  expect((await statFusePath(fs, "/home/test/skills/user.txt")).mode & 0o777).toBe(0o600);
  await runMutations([fileMutation.removeDirectory({ path: "~/skills", force: true })], {
    fs,
    homeDir: "/home/test"
  });
  await expect(statFusePath(fs, "/home/test/skills")).rejects.toHaveProperty("code", "ENOENT");
});
