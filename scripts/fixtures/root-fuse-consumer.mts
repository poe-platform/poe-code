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
  await removeFusePath(fs, "/after");
  for (const filename of ["/before", "/after"]) {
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
