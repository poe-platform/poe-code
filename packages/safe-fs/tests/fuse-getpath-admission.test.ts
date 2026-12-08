import {expect,it} from "vitest";
import {MemoryFileSystem} from "../src/fs/memory/index.js";
import {createDeviceFuseFileSystem} from "../src/fs/devices/fuse.js";
import {createMountFuseFileSystem} from "../src/fs/mount/fuse.js";

it.each(["devices","mount"] as const)("%s omits directory path discovery when its backend cannot provide it", async wrapper => {
  const memory = new MemoryFileSystem(), native = memory.fuse!;
  const backing = {...native};
  delete backing.getpath;
  const fs = wrapper === "devices" ? createDeviceFuseFileSystem(backing)
    : createMountFuseFileSystem([{path:"/",core:backing,readOnly:false}]);
  expect(fs.getpath).toBeUndefined();
  await fs.destroy(); await native.destroy();
});
