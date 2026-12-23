import { inlinePngInput } from "./inline-input.js";
import { isMpc, mpcCachePath, mpcInput } from "./mpc-input.js";
import { withImageSource, type ImageByteSource } from "@poe-code/image-ast/portable";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { FsError, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { resolvePath } from "safe-bash-contracts/path";
import type { CommandContext } from "safe-bash-contracts/command";
import { readBytes } from "safe-bash-contracts/io";
export interface ImageFileInput {
    readonly memoryBudget?: CommandContext["memoryBudget"];
    readonly filesystem: FuseFileSystem;
    readonly cwd: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly stdin?: AsyncIterable<Uint8Array>;
    readonly inputBudget?: {
        check(bytes: number): void;
    };
}
export interface ImageInputReader {
    <Result>(path: string, inspect: (source: ImageByteSource) => Promise<Result>): Promise<Result | undefined>;
    /** Retire input backing before publishing derived output. */
    close(): Promise<void>;
}
const missing = (error: unknown) => error instanceof FsError && ["ENOENT", "ENOTDIR", "EISDIR", "EACCES", "EPERM"].includes(error.code);
export async function withImageInputs<T>(input: ImageFileInput, stdinBytes: Uint8Array | undefined, signal: AbortSignal, run: (reader: ImageInputReader) => Promise<T>): Promise<T> {
    const { filesystem: fs, cwd, env = {}, stdin, inputBudget } = input, io = { signal };
    let total = 0, failed = true, stdinSource: ImageByteSource | undefined, stdinStorage: PagedStorage | undefined;
    const charge = (size: number) => { total += size; inputBudget?.check(total); };
    const snapshot = async (stream: AsyncIterable<Uint8Array>, backing: PagedStorage): Promise<ImageByteSource> => {
        const base = backing.allocate(0);
        let size = 0;
        for await (const chunk of readBytes(stream, signal)) {
            charge(chunk.length);
            const position = backing.allocate(chunk.length);
            for (let offset = 0; offset < chunk.length; offset += 16384)
                await backing.write(position + offset, chunk.subarray(offset, offset + 16384));
            size += chunk.length;
        }
        return { size, async read(position, length) {
                if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0 || length < 0 || position + length > size)
                    throw new RangeError("Invalid image input range");
                const bytes = new Uint8Array(length);
                for (let offset = 0; offset < length; offset += 16384)
                    bytes.set(await backing.read(base + position + offset, Math.min(16384, length - offset)), offset);
                return bytes;
            } };
    };
    const fileStorages = new Set<PagedStorage>();
    let retired = false, closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
        retired = true;
        const results = await Promise.allSettled([...fileStorages, ...(stdinStorage ? [stdinStorage] : [])].map(storage => storage.close()));
        for (const result of results) if (result.status === "rejected") throw result.reason;
    })();
    const readFile: ImageInputReader = Object.assign(async <Result>(path: string, inspect: (source: ImageByteSource) => Promise<Result>) => {
        if (retired)
            throw new FsError("ECANCELED");
        let result: Result | undefined;
        if (path === "-") {
            if (!stdinSource) {
                if (stdinBytes) {
                    charge(stdinBytes.length);
                    stdinSource = { size: stdinBytes.length, async read(position, length) { return stdinBytes!.subarray(position, position + length); } };
                }
                else if (stdin) {
                    stdinStorage = new PagedStorage({ fs, cwd, env, signal, ...(input.memoryBudget ? { memoryBudget: input.memoryBudget } : {}) });
                    stdinSource = await snapshot(stdin, stdinStorage);
                }
            }
            if (stdinSource)
                result = await inspect(stdinSource);
        }
        else {
            const absolute = resolvePath(cwd, path);
            let acquired = false;
            try {
                const handle = await openFuseFile(fs, absolute, { flag: "r", signal });
                acquired = true;
                let backing: PagedStorage | undefined, succeeded = false;
                try {
                    let seekable = false;
                    try { seekable = (await fs.fileInfo?.(handle.ino, handle.fh, io))?.seekable === true; }
                    catch (error) { if (!(error instanceof FsError && error.code === "ENOTSUP")) throw error; }
                    if (seekable) {
                        result = await withImageSource(handle, fs, signal, source => {
                            charge(source.size); return inspect(source);
                        });
                    } else {
                        backing = new PagedStorage({ fs, cwd, env, signal, ...(input.memoryBudget ? { memoryBudget: input.memoryBudget } : {}) });
                        fileStorages.add(backing);
                        const stream = (async function* () {
                            let offset = 0n;
                            for (;;) {
                                signal.throwIfAborted();
                                const bytes = await fs.read(handle.ino, handle.fh, offset, 16384, io);
                                signal.throwIfAborted();
                                if (!(bytes instanceof Uint8Array) || bytes.length > 16384) throw new FsError("EIO");
                                if (!bytes.length) return;
                                offset += BigInt(bytes.length);
                                yield bytes;
                            }
                        })();
                        const source = await snapshot(stream, backing);
                        await handle.release();
                        result = await inspect(source);
                    }
                    succeeded = true;
                } finally {
                    const cleanup = await Promise.allSettled([handle.release(), ...(backing ? [backing.close()] : [])]);
                    if (backing) fileStorages.delete(backing);
                    if (succeeded) for (const item of cleanup) if (item.status === "rejected") await Promise.reject(item.reason);
                }
            }
            catch (error) {
                if (acquired || !missing(error))
                    throw error;
            }
        }
        return result;
    }, { close });
    const read: ImageInputReader = Object.assign(async <Result>(path: string, consume: (source: ImageByteSource) => Promise<Result>) => {
        if (retired) throw new FsError("ECANCELED");
        if (path.slice(0, 7).toLowerCase() === "inline:") {
            const target = path.slice(7);
            const inspect = async (source: ImageByteSource): Promise<Result> => {
                const steps = inlinePngInput(source.size);
                let next = steps.next();
                while (!next.done) {
                    signal.throwIfAborted();
                    next = steps.next(await source.read(next.value.offset, next.value.length, io));
                }
                const layout = next.value;
                charge(layout.size);
                return consume({ size: layout.size, async read(position, length) {
                    const reads = layout.read(position, length);
                    let next = reads.next();
                    while (!next.done) {
                        signal.throwIfAborted();
                        next = reads.next(await source.read(next.value.offset, next.value.length, io));
                    }
                    return next.value;
                } });
            };
            if (target.startsWith("data:")) {
                charge(target.length);
                return inspect({ size: target.length, async read(position, length) {
                    return new TextEncoder().encode(target.slice(position, position + length));
                } });
            }
            return readFile(target, inspect);
        }
        const inspect = async (source: ImageByteSource): Promise<Result> => {
            if (!isMpc(await source.read(0, Math.min(19, source.size), io))) return consume(source);
            const cachePath = mpcCachePath(path);
            let found = false;
            const result = await readFile(cachePath, async cache => {
                found = true;
                const steps = mpcInput(source.size, cache.size);
                let next = steps.next();
                while (!next.done) {
                    signal.throwIfAborted();
                    next = steps.next(await source.read(next.value.offset, next.value.length, io));
                }
                const layout = next.value;
                return consume({ size: layout.size, async read(position, length) {
                    const reads = layout.read(position, length);
                    let part = reads.next();
                    while (!part.done) {
                        signal.throwIfAborted();
                        part = reads.next(await cache.read(part.value.offset, part.value.length, io));
                    }
                    return part.value;
                } });
            });
            if (!found) throw new Error(`Missing MPC pixel cache '${cachePath}'`);
            return result!;
        };
        return readFile(path, inspect);
    }, { close });
    try {
        const result = await run(read);
        failed = false;
        return result;
    }
    finally {
        try {
            await close();
        }
        catch (error) {
            if (!failed)
                await Promise.reject(error);
        }
    }
}
