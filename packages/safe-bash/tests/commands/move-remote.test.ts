import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createS3Transport, MockS3Client, S3FileSystem } from "../../src/fs/s3/index.js";
import { WebDavFileSystem } from "../../src/fs/webdav/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { Shell } from "../../src/shell/index.js";
import { MockDav } from "../fs/webdav/mock.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const kind of ["s3", "webdav"] as const) for (const existing of [false, true]) {
  for (const race of ["none", "destination", "source", "unsupported"] as const) {
    test(`native ${kind} move preserves guarded publication: existing=${existing}, race=${race}`, async () => {
      const source = new MemoryFileSystem();
      await source.writeFile("/input", bytes("source"));
      await source.chmod("/input", 0o640);
      const service = new MockS3Client({ buckets: ["bucket"] });
      const dav = new MockDav();
      const destination = kind === "s3"
        ? new S3FileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) })
        : new WebDavFileSystem({ baseUrl: "https://move.invalid/dav/", fetch: dav.createFetch(), requestStreamSupport: true });
      if (existing) await destination.writeFile("/output", bytes("previous"));
      const sourceCore = source.fuse!, destinationCore = destination.fuse!;
      let reads = 0, publications = 0, removals = 0;
      const sourceRead = sourceCore.read, sourceUnlink = sourceCore.unlink!, destinationPublish = destinationCore.publish!;
      const sourceView = Object.assign(sourceCore, {
        async read(...args: Parameters<typeof sourceCore.read>) { reads++; return sourceRead(...args); },
        async unlink(...args: Parameters<NonNullable<typeof sourceCore.unlink>>) {
          removals++;
          if (race === "source") await source.writeFile("/input", bytes("changed"));
          return sourceUnlink(...args);
        },
      });
      const destinationView = Object.assign(destinationCore, {
        async publish(...args: Parameters<NonNullable<typeof destinationCore.publish>>) {
          publications++;
          assert.equal(args[3].mode, undefined);
          if (race === "destination") await destination.writeFile("/output", bytes("competitor"));
          return destinationPublish(...args);
        },
      });
      if (race === "unsupported") delete (destinationView as { publish?: unknown }).publish;
      const fs = createMountFuseFileSystem([
        { path: "/", core: new MemoryFileSystem().fuse!, readOnly: false },
        { path: "/source", core: sourceView, readOnly: false },
        { path: "/destination", core: destinationView, readOnly: false },
      ]);
      const shell = new Shell({ fs });
      for (const command of filesystemCommands()) shell.register(command);
      try {
        const result = await shell.exec("mv /source/input /destination/output");
        assert.equal(result.exitCode, race === "none" ? 0 : 1, result.stderr);
        if (race === "none") {
          assert.deepEqual(await destination.readFile("/output"), bytes("source"));
          await assert.rejects(source.stat("/input"), { code: "ENOENT" });
          assert.equal(publications, 1); assert.equal(removals, 1);
        } else {
          assert.deepEqual(await source.readFile("/input"), bytes(race === "source" ? "changed" : "source"));
          if (race === "unsupported") {
            assert.match(result.stderr, /ENOTSUP/);
            assert.equal(reads, 0); assert.equal(publications, 0); assert.equal(removals, 0);
            if (existing) assert.deepEqual(await destination.readFile("/output"), bytes("previous"));
            else await assert.rejects(destination.stat("/output"), { code: "ENOENT" });
          } else {
            assert.match(result.stderr, kind === "webdav" && !existing && race === "destination" ? /EEXIST/ : /EAGAIN/);
            assert.deepEqual(await destination.readFile("/output"), bytes(race === "destination" ? "competitor" : "source"));
            assert.equal(removals, race === "source" ? 1 : 0);
          }
        }
      } finally { await shell.dispose(); await fs.destroy(); }
    });
  }
}

for (const admission of [undefined, false]) test(`native move requires positive source removal admission: ${admission}`, async () => {
  const source = new MemoryFileSystem(), destination = new MemoryFileSystem();
  await source.writeFile("/input", bytes("source"));
  await destination.writeFile("/output", bytes("previous"));
  const core = source.fuse!, getattr = core.getattr.bind(core), read = core.read.bind(core);
  let reads = 0, removals = 0;
  core.getattr = async (...args) => {
    const { conditionalRemoval: ignored, ...attr } = await getattr(...args);
    return admission === undefined ? attr : { ...attr, conditionalRemoval: admission };
  };
  core.read = async (...args) => { reads++; return read(...args); };
  core.unlink = async () => { removals++; throw new Error("unadmitted removal"); };
  const fs = createMountFuseFileSystem([
    { path: "/", core: destination.fuse!, readOnly: false },
    { path: "/source", core, readOnly: false },
  ]);
  const shell = new Shell({ fs });
  for (const command of filesystemCommands()) shell.register(command);
  try {
    const result = await shell.exec("mv /source/input /output");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "mv: ENOTSUP: conditional source removal unavailable '/source/input'\n");
    assert.equal(reads, 0); assert.equal(removals, 0);
    assert.deepEqual(await source.readFile("/input"), bytes("source"));
    assert.deepEqual(await destination.readFile("/output"), bytes("previous"));
  } finally { await shell.dispose(); await fs.destroy(); }
});
