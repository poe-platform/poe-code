import { readFuseFileStream } from '../src/fs/fuse-runtime.js';
import { expect, it } from 'vitest';
import { createDeviceFuseFileSystem } from '../src/fs/devices/index.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';

it('closing a canceled unstarted DeviceFS reader never admits backing VFS work', async () => {
  for (const reason of [false, 0, '', null, undefined, NaN]) {
    const backing = createMemoryFuseFileSystem();
    const controller = new AbortController();
    let queries = 0;
    let opens = 0;
    backing.lookup = async () => { queries++; throw new Error("cleanup looked up a path"); };
    backing.open = async () => { opens++; throw new Error('cleanup opened a reader'); };
    backing.openSnapshot = async () => { opens++; throw new Error('cleanup opened a snapshot'); };
    const view = createDeviceFuseFileSystem(backing);
    const iterator = readFuseFileStream(view, '/input', { signal: controller.signal });
    controller.abort(reason);
    const closing = iterator.return(undefined);
    await expect(iterator.return(undefined)).resolves.toEqual({ done: true, value: undefined });
    await expect(closing).resolves.toEqual({ done: true, value: undefined });
    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
    expect(queries).toBe(0);
    expect(opens).toBe(0);
    await view.destroy(); await backing.destroy();
  }
});
