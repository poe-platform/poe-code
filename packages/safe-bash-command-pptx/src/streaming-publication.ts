import { FsError, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import type { FuseEntry, ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";

/** Conditional publication owns staging; verify the input after source EOF. */
export async function publishPptxSource(context: CommandContext, path: string, source: ByteSource | Iterable<Uint8Array>,
  expected: FuseEntry | null, parent: ResolvedFusePath & { readonly name: Uint8Array }, verify: () => Promise<void>): Promise<void> {
  const { fs, signal } = context;
  await assertPptxStreamPublication(context, path);
  if (expected && expected.attr.revision === undefined) throw new FsError("ENOTSUP");
  const chunks = (async function* () {
    for await (const chunk of source) {
      signal.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new FsError("EIO");
      for (let offset = 0; offset < chunk.length; offset += 16384) {
        const bytes = chunk.subarray(offset, offset + 16384);
        await writeFileOutput(context, bytes, async () => {});
        yield bytes;
      }
    }
    await verify();
  })();
  const published = await fs.publish!(parent.ino, parent.name, chunks, {
    expected: expected?.attr.revision ?? null, ancestors: parent.ancestors,
    ...(expected?.attr.mode === undefined ? {} : { mode: expected.attr.mode & 0o7777 }), signal,
  });
  await fs.forget(published.ino, 1);
}

export async function assertPptxStreamPublication(context: CommandContext, path: string): Promise<void> {
  context.signal.throwIfAborted();
  if (!context.fs.publish) throw new FsError("ENOTSUP", { path });
}
