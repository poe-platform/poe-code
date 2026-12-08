import { PagedStorage } from "@poe-code/safe-fs/storage";
import { resolveFusePath, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { type ByteSource } from "safe-bash-contracts";
import { writeFileOutputCounted } from "safe-bash-contracts/filesystem-output-budget";
import { MikeError, type NativeWork } from "./native-work.js";

export interface InPlaceTarget {
  readonly original: ResolvedFusePath;
  readonly source: ByteSource;
}

export async function captureInPlace(path: string, work: NativeWork): Promise<InPlaceTarget> {
  const fs = work.context.fs;
  if (!fs.publish) throw new MikeError("in-place update requires atomic FUSE publication");
  const original = await work.acquire(() => resolveFusePath(fs, path, { signal: work.signal }), entry => entry.forget());
  if (original.attr.type !== "file" || original.attr.nlink !== 1n) {
    throw new MikeError("in-place update requires a singly linked regular file");
  }
  if (!original.attr.revision) throw new MikeError("in-place update requires atomic FUSE revisions");
  const fh = await work.acquire(() => fs.open(original.ino, { access: "read", signal: work.signal }),
    handle => fs.release(original.ino, handle));
  const source = (async function* (): ByteSource {
    if (Number.isFinite(work.remainingInputBytes) && original.attr.size > BigInt(work.remainingInputBytes)) {
      throw new MikeError("yq limit exceeded: maxInputBytes");
    }
    let offset = 0n;
    while (true) {
      work.assertOpen();
      const bytes = await work.track(fs.read(original.ino, fh, offset, Math.min(16384, work.remainingInputBytes + 1), { signal: work.signal }));
      if (!bytes.length) return;
      offset += BigInt(bytes.length);
      yield bytes;
    }
  })();
  return { original, source };
}

/** Store accumulated results in caller backing, keeping UTF-8 writes bounded. */
export class InPlaceOutput {
  private readonly storage: PagedStorage;
  private readonly start: number;
  private size = 0;
  constructor(private readonly work: NativeWork) {
    this.storage = new PagedStorage({ ...work.context, signal: work.signal }, 4);
    this.start = this.storage.allocate(0);
    work.register(() => this.storage.close());
  }
  async append(text: string): Promise<void> {
    for await (const bytes of this.work.encode(text)) {
      await this.work.track(this.storage.append(bytes));
      this.size += bytes.length;
    }
  }

  async *bytes(): AsyncGenerator<Uint8Array> {
    for (let offset = 0; offset < this.size; offset += 16384) {
      this.work.assertOpen();
      yield await this.work.track(this.storage.read(this.start + offset, Math.min(16384, this.size - offset)));
    }
  }
}

export async function publishInPlace(target: InPlaceTarget, data: Uint8Array | ByteSource, work: NativeWork): Promise<void> {
  const fs = work.context.fs;
  const { original } = target;
  const binding = original.ancestors.at(-1)!;
  const source = data instanceof Uint8Array ? (async function* () { yield data; })() : data;
  const counted = (async function* (): ByteSource {
    for await (const chunk of source) for (let offset = 0; offset < chunk.length; offset += 16384) {
      work.assertOpen();
      const bytes = chunk.subarray(offset, offset + 16384);
      await work.track(writeFileOutputCounted({ signal: work.signal, preserveWriteReceipt: true,
        ...(work.context.registerCleanup ? { registerCleanup: work.context.registerCleanup } : {}) },
        bytes, async () => bytes.length));
      yield bytes;
    }
  })();
  await work.acquire(() => fs.publish!(binding.parent, binding.name, counted, {
    expected: original.attr.revision!,
    ancestors: original.ancestors,
    ...(original.attr.mode === undefined ? {} : { mode: original.attr.mode & 0o7777 }),
    signal: work.signal,
  }), entry => fs.forget(entry.ino, 1));
  work.assertOpen();
}
