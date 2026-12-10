import { createWebDavFuseFileSystem, writeFuseFile, type WebDavFetch } from "poe-code/safe-fs";

type Assert<Condition extends true> = Condition;
export type RequestInitRemainsUnmodified = Assert<
  "duplex" extends keyof RequestInit ? false : true
>;

const transport: WebDavFetch = globalThis.fetch;
const filesystem = createWebDavFuseFileSystem({
  baseUrl: "https://example.invalid/dav/",
  fetch: transport
});
const upload: (path: string, source: AsyncIterable<Uint8Array>) => Promise<void> =
  (path, source) => writeFuseFile(filesystem, path, source);
void upload;
