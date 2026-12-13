import {
  createMemoryFuseFileSystem,
  FsError,
  getFuseRuntimeIdentity,
  readFuseFile,
  removeFusePath,
  renameFusePath,
  writeFuseFile,
  type FuseFileSystem
} from "poe-code/safe-fs/core";
import {
  FsError as PublicFsError,
  getFuseRuntimeIdentity as publicRuntimeIdentity,
  readFuseFile as publicRead,
  type FuseFileSystem as PublicFileSystem
} from "@poe-platform/safe-fs/core";
import { Shell } from "poe-code/safe-bash/shell";
import { makeFsModule, run } from "poe-code/safe-js/core";
import { createConfigStore, defineScope } from "poe-code/config";

const fs: FuseFileSystem = createMemoryFuseFileSystem();
const publicFs: PublicFileSystem = fs;
try {
  if (FsError !== PublicFsError || getFuseRuntimeIdentity(fs) !== publicRuntimeIdentity(publicFs)) {
    throw new Error("Root and public SafeFS must share runtime identity");
  }
  await writeFuseFile(fs, "/before", new TextEncoder().encode("FUSE consumer"));
  await renameFusePath(fs, "/before", "/after");
  if (new TextDecoder().decode(await publicRead(publicFs, "/after")) !== "FUSE consumer") {
    throw new Error("Public SafeFS could not read the root consumer's renamed file");
  }
  await writeFuseFile(publicFs, "/config.json", new TextEncoder().encode(JSON.stringify({
    consumer: { value: "FUSE consumer" }
  })));
  const config = createConfigStore({ fs: publicFs, filePath: "/config.json" }).scope(defineScope("consumer", {
    value: { type: "string", default: "", doc: "Installed FUSE consumer value" }
  }));
  if (await config.get("value") !== "FUSE consumer") {
    throw new Error("Root configuration could not read public SafeFS");
  }
  await config.set("value", "updated");
  const stored = JSON.parse(new TextDecoder().decode(await publicRead(publicFs, "/config.json")));
  if (stored.consumer?.value !== "updated") {
    throw new Error("Root configuration did not write to public SafeFS");
  }
  const guest = await run(`
    import * as fs from "fs";
    const contents = await fs.readFile("/after", "utf8");
    await fs.writeFile("/safejs-before", contents);
    await fs.rename("/safejs-before", "/safejs-created");
    return contents;
  `, { modules: { fs: makeFsModule({ adapter: publicFs }) } });
  if (!guest.ok || guest.returnValue !== "FUSE consumer") {
    throw new Error(`Root SafeJS could not use public SafeFS: ${JSON.stringify(guest)}`);
  }
  if (new TextDecoder().decode(await publicRead(publicFs, "/safejs-created")) !== "FUSE consumer") {
    throw new Error("SafeJS did not write and rename the file on public SafeFS");
  }
  const shell = new Shell({ fs: publicFs });
  try {
    const result = await shell.exec('value=$(< /after); [[ "$value" == "FUSE consumer" ]] && : > /shell-created');
    if (result.exitCode !== 0 || result.stdout !== "" || result.stderr !== "") {
      throw new Error(`Root shell could not use public SafeFS: ${JSON.stringify(result)}`);
    }
  } finally {
    await shell.dispose();
  }
  // Disposing a shell must leave its caller-owned filesystem usable.
  if ((await publicRead(publicFs, "/shell-created")).byteLength !== 0) {
    throw new Error("Shell redirection did not create an empty file on public SafeFS");
  }
  await removeFusePath(fs, "/shell-created");
  await removeFusePath(fs, "/safejs-created");
  await removeFusePath(fs, "/after");
  await removeFusePath(fs, "/config.json");
  for (const filename of ["/before", "/after", "/shell-created", "/safejs-before", "/safejs-created", "/config.json"]) {
    try {
      await readFuseFile(fs, filename);
    } catch (error) {
      if (error instanceof PublicFsError && error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error("Removed FUSE path still exists: " + filename);
  }
} finally {
  await fs.destroy();
}
