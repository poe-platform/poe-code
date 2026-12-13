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
  await removeFusePath(fs, "/after");
  for (const filename of ["/before", "/after", "/shell-created"]) {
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
