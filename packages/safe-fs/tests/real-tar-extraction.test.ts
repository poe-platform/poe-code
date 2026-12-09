import { expect, it, vi } from "vitest";
import { createTarCommand } from "../../safe-bash-command-tar/src/index.js";
import { toByteSource } from "../src/contracts/io.js";
import { runSafeBashCli } from "../../../src/cli/safe-bash-main.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const bytes = (text: string) => new TextEncoder().encode(text);

async function archiveFixture() {
  const backing = createMemoryFuseFileSystem();
  const cli = async (command: string) => {
    let stderr = "";
    const code = await runSafeBashCli(["-c", command], {
      workspaceRoot: "/host", cwd: "/host", homeDir: "/home", workspaceBackend: backing,
      stdout: () => {}, stderr: chunk => { stderr += new TextDecoder().decode(chunk); },
    });
    return { code, stderr };
  };
  try {
    await mkdirFusePath(backing, "/source/package", { recursive: true });
    await mkdirFusePath(backing, "/out");
    await writeFuseFile(backing, "/source/package/package.json", bytes('{"name":"fixture"}'));
    await writeFuseFile(backing, "/source/package/index.js", bytes("export default 42;"), { mode: 0o750 });
    const created = await cli("tar -czf archive.tgz -C source package");
    expect(created.code, created.stderr).toBe(0);
    return { backing, cli };
  } catch (error) { await backing.destroy(); throw error; }
}

it("extracts an npm-shaped archive through the CLI mount and preserves the replaced inode", async () => {
  const { backing, cli } = await archiveFixture();
  try {
    await mkdirFusePath(backing, "/out/package");
    await writeFuseFile(backing, "/out/package/index.js", bytes("old"));
    const file = await resolveFusePath(backing, "/out/package/index.js");
    try {
      const handle = await backing.open(file.ino);
      try {
        const result = await cli("tar -xzpf archive.tgz -C out");
        expect(result.code, result.stderr).toBe(0);
        expect(await backing.read(file.ino, handle, 0n, 3)).toEqual(bytes("old"));
        expect(await readFuseFile(backing, "/out/package/index.js")).toEqual(bytes("export default 42;"));
        expect(await readFuseFile(backing, "/out/package/package.json")).toEqual(bytes('{"name":"fixture"}'));
        expect((await statFusePath(backing, "/out/package/index.js")).mode! & 0o777).toBe(0o750);
      } finally { await backing.release(file.ino, handle); }
    } finally { await file.forget(); }
  } finally { await backing.destroy(); }
});

it.each(["file", "directory", "symlink"])("preserves a competing %s during CLI publication", async replacement => {
  const { backing, cli } = await archiveFixture();
  try {
    await mkdirFusePath(backing, "/out/package");
    await mkdirFusePath(backing, "/other");
    const publish = backing.publish!;
    const conflict = vi.spyOn(backing, "publish").mockImplementationOnce((parent, name, source, options) => {
      const racingSource = async function* () {
        yield* source;
        if (replacement === "file") {
          await writeFuseFile(backing, "/out/package/index.js", bytes("winner"));
        } else {
          await renameFusePath(backing, "/out", "/saved");
          if (replacement === "directory") await mkdirFusePath(backing, "/out");
          else await symlinkFusePath(backing, bytes("/other"), "/out");
        }
      };
      return publish(parent, name, racingSource(), options);
    });
    const result = await cli("tar -xzf archive.tgz -C out package/index.js");
    expect(result.code, result.stderr).not.toBe(0);
    expect(conflict).toHaveBeenCalledOnce();
    if (replacement === "file") {
      expect(await readFuseFile(backing, "/out/package/index.js")).toEqual(bytes("winner"));
      expect((await readFuseDirectory(backing, "/out/package")).map(entry => entry.name)).toEqual([bytes("index.js")]);
    } else {
      expect(await readFuseDirectory(backing, "/out")).toEqual([]);
      expect(await readFuseDirectory(backing, "/saved/package")).toEqual([]);
      expect(await readFuseDirectory(backing, "/other")).toEqual([]);
    }
  } finally { await backing.destroy(); }
});

it("rejects directory creation below an extraction mount whose outer ancestor changed", async () => {
  const root = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/outer");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false }, { path: "/outer/mount", core: backing, readOnly: false },
  ]);
  try {
    const directory = await resolveFusePath(fs, "/outer/mount");
    try {
      await renameFusePath(root, "/outer", "/saved");
      await mkdirFusePath(root, "/outer");
      await expect(fs.mkdir!(directory.ino, bytes("new"), 0o700, { expected: null, ancestors: directory.ancestors }))
        .rejects.toMatchObject({ code: "EAGAIN" });
      expect(await readFuseDirectory(backing, "/")).toEqual([]);
    } finally { await directory.forget(); }
  } finally { await fs.destroy(); await backing.destroy(); await root.destroy(); }
});

it("refuses archive extraction on a native workspace before creating a host entry", async () => {
  const { backing } = await archiveFixture();
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  const mount = createMountFuseFileSystem([
    { path: "/", core: backing, readOnly: false }, { path: "/host", core: fs, readOnly: false },
  ]);
  try {
    let stderr = "";
    const code = await runSafeBashCli(["-c", "tar -xzf archive.tgz -C /host"], {
      workspaceRoot: "/", cwd: "/", fs: mount,
      stdout: () => {}, stderr: chunk => { stderr += new TextDecoder().decode(chunk); },
    });
    expect(code).not.toBe(0);
    expect(stderr).toContain("filesystem does not support atomic file publication");
    expect(binding.realLookup).not.toHaveBeenCalled();
  } finally { await mount.destroy(); await fs.destroy(); await backing.destroy(); }
});

it.each([["/out", ""], ["/out/package", ""], ["/out/top", "--one-top-level=top"]])("retains extraction directory %s between members", async (directory, option) => {
  const { backing, cli } = await archiveFixture();
  try {
    const publish = backing.publish!;
    vi.spyOn(backing, "publish").mockImplementationOnce(async (...args) => {
      const committed = await publish(...args);
      await renameFusePath(backing, directory, "/saved");
      await mkdirFusePath(backing, directory);
      return committed;
    });
    const result = await cli(`tar -xzf archive.tgz -C out ${option}`);
    expect(await readFuseDirectory(backing, directory)).toEqual([]);
    expect(result.code, result.stderr).not.toBe(0);
  } finally { await backing.destroy(); }
});

it.each(["--delay-directory-restore", "--no-delay-directory-restore"])("preserves a replacement directory mode with %s", async option => {
  const { backing, cli } = await archiveFixture();
  try {
    await writeFuseFile(backing, "/source/last", bytes("last"));
    const archive = await cli("tar -czf archive.tgz -C source package last");
    expect(archive.code, archive.stderr).toBe(0);
    const publish = backing.publish!;
    let count = 0;
    vi.spyOn(backing, "publish").mockImplementation(async (...args) => {
      const committed = await publish(...args);
      if (++count === 2) {
        await renameFusePath(backing, "/out/package", "/saved");
        await mkdirFusePath(backing, "/out/package", { mode: 0o701 });
      }
      return committed;
    });
    const result = await cli(`tar -xzpf archive.tgz -C out ${option}`);
    expect((await statFusePath(backing, "/out/package")).mode! & 0o777).toBe(0o701);
    expect(result.code, result.stderr).not.toBe(0);
  } finally { await backing.destroy(); }
});

it("retires private member bytes on cancellation and keeps the old destination", async () => {
  const { backing } = await archiveFixture();
  try {
    await mkdirFusePath(backing, "/out/package");
    await writeFuseFile(backing, "/out/package/index.js", bytes("old"));
    const controller = new AbortController();
    const publish = backing.publish!;
    let closed = false;
    vi.spyOn(backing, "publish").mockImplementationOnce((parent, name, source, options) => {
      const interrupted = async function* () {
        try {
          for await (const chunk of source) {
            yield chunk;
            controller.abort(false);
          }
        } finally { closed = true; }
      };
      return publish(parent, name, interrupted(), options);
    });
    await expect(createTarCommand().execute({
      command: "tar", args: ["-xzf", "/archive.tgz", "-C", "/out", "package/index.js"], cwd: "/",
      env: {}, fs: backing, signal: controller.signal, stdin: toByteSource(new Uint8Array()),
      stdout: { async write() {} }, stderr: { async write() {} },
    })).rejects.toBe(false);
    expect(closed).toBe(true);
    expect(await readFuseFile(backing, "/out/package/index.js")).toEqual(bytes("old"));
    expect((await readFuseDirectory(backing, "/out/package")).map(entry => entry.name)).toEqual([bytes("index.js")]);
  } finally { await backing.destroy(); }
});
