import fs from 'node:fs';
import { Directory, File, type Inode } from '@bjorn3/browser_wasi_shim';

/** Bundled files stay read-only and owned by this invocation's worker. */
export function runtimeDirectory(url: URL): Map<string, Inode> {
  const entries = new Map<string, Inode>();
  for (const entry of fs.readdirSync(url, { withFileTypes: true })) {
    if (entry.isDirectory()) entries.set(entry.name, new Directory(runtimeDirectory(new URL(entry.name + '/', url))));
    else if (entry.isFile()) {
      const fileUrl = new URL(entry.name, url);
      const file = new File([], { readonly: true });
      let data: Uint8Array | undefined, size: bigint | undefined;
      // Stat and directory listings need only metadata. The shim accesses data
      // on reads/seek; retain its Uint8Array slice semantics and descriptor cursors.
      Object.defineProperties(file, {
        data: { get: () => data ??= new Uint8Array(fs.readFileSync(fileUrl)) },
        size: { get: () => data ? BigInt(data.byteLength) : size ??= fs.statSync(fileUrl, { bigint: true }).size },
      });
      entries.set(entry.name, file);
    }
  }
  return entries;
}
