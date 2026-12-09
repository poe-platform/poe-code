import { expect, it, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
it('writes through existing readwrite handles without creating or truncating files', async () => {
    const core = createMemoryFuseFileSystem();
    await expect(writeFuseFile(core, '/missing', new Uint8Array([65]), { flag: 'r', access: 'readwrite' })).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFuseFile(core, '/file', new Uint8Array([65, 66, 67]));
    await writeFuseFile(core, '/file', new Uint8Array([68]), { flag: 'r', access: 'readwrite' });
    expect(await readFuseFile(core, '/file')).toEqual(new Uint8Array([68, 66, 67]));
    await expect(writeFuseFile(core, '/file', new Uint8Array([69]), { flag: 'r' })).rejects.toMatchObject({ code: 'EBADF' });
    expect(await readFuseFile(core, '/file')).toEqual(new Uint8Array([68, 66, 67]));
    await core.destroy();
});
it('streams bounded writes with backpressure through one retained inode', async () => {
    const core = createMemoryFuseFileSystem();
    const write = core.write!;
    let consumed = 0;
    const sizes: number[] = [];
    const writing = vi.spyOn(core, 'write').mockImplementation(async (ino, fh, offset, bytes, options) => {
        expect(consumed).toBe(1);
        sizes.push(bytes.length);
        return write(ino, fh, offset, bytes.subarray(0, 32768), options);
    });
    let closed = false;
    const source = { async *[Symbol.asyncIterator]() {
            try {
                consumed++;
                yield new Uint8Array(131073).fill(65);
                consumed++;
            }
            finally {
                closed = true;
            }
        } };
    await writeFuseFile(core, '/file', source);
    expect(writing).toHaveBeenCalledTimes(5);
    expect(sizes.every(size => size <= 65536)).toBe(true);
    expect(consumed).toBe(2);
    expect(closed).toBe(true);
    expect((await readFuseFile(core, '/file')).length).toBe(131073);
    await core.destroy();
});
it.each([false, null, 0, ''])('closes a stream and its handle while preserving cancellation %j', async (reason) => {
    const core = createMemoryFuseFileSystem();
    const controller = new AbortController();
    let consumed = 0, closed = false;
    const release = vi.spyOn(core, 'release');
    const source = { async *[Symbol.asyncIterator]() {
            try {
                consumed++;
                yield new Uint8Array([65]);
                controller.abort(reason);
                consumed++;
                yield new Uint8Array([66]);
                consumed++;
            }
            finally {
                closed = true;
            }
        } };
    await expect(writeFuseFile(core, '/file', source, { signal: controller.signal })).rejects.toBe(reason);
    expect(consumed).toBe(2);
    expect(closed).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(await readFuseFile(core, '/file')).toEqual(new Uint8Array([65]));
    await core.destroy();
});
