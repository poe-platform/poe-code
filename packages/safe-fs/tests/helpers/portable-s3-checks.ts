import { compareFuseInodes, readFuseFile, readFuseDirectory, resolveFusePath, scopeFuseFileSystem } from "../../src/core.js";
import { MockS3Client, createS3FuseFileSystem } from "../../src/fs/s3/index.js";
import { dirname } from "../../src/contracts/path.js";

export async function run(): Promise<boolean> {
  if ("Buffer" in globalThis || "process" in globalThis) throw new Error("Node globals present");
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "nested/file", Body: Uint8Array.of(1, 2) });
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: client });
  const retained = [fs];
  try {
  if (dirname("/nested/file") !== "/nested" || (await readFuseFile(fs, "/nested/file"))[1] !== 2) throw new Error("read failed");
  const results = await Promise.allSettled([1, 2].map(value => client.putObject({ Bucket: "bucket", Key: "exclusive", Body: Uint8Array.of(value), IfNoneMatch: "*" })));
  if (results.filter(result => result.status === "fulfilled").length !== 1) throw new Error("conditional write raced");
  await client.putObject({ Bucket: "bucket", Key: "nested/😀", Body: Uint8Array.of(3) });
  if ((await readFuseDirectory(fs, "/nested")).length !== 2) throw new Error("listing failed");
  let rewrite = false;
  const forwarding = new Proxy(client, { get(target, key) {
    if (key === "headObject") return (input: Parameters<typeof client.headObject>[0]) => {
      if (rewrite && input.Key === "nested/file") Object.assign(input, { Key: "nested/😀" });
      return client.headObject({ ...input });
    };
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const forwarded = createS3FuseFileSystem({ bucket: "bucket", transport: forwarding });
  retained.push(forwarded);
  const original = await resolveFusePath(fs, "/nested/file");
  const forwardedFile = await resolveFusePath(forwarded, "/nested/file");
  try {
    if (await compareFuseInodes(fs, original.ino, forwarded, forwardedFile.ino, {}) !== undefined) throw new Error("forwarded transport acquired identity authority");
  } finally { await original.forget(); await forwardedFile.forget(); }
  rewrite = true;
  const rewritten = await resolveFusePath(forwarded, "/nested/file");
  const other = await resolveFusePath(fs, "/nested/😀");
  try {
    if (await compareFuseInodes(forwarded, rewritten.ino, fs, other.ino, {}) !== undefined) throw new Error("mutated query acquired authority");
  } finally { await rewritten.forget(); await other.forget(); }
  let calls = 0;
  const limit = new Error("request budget exceeded");
  const scoped = scopeFuseFileSystem(fs, () => { if (++calls > 1) throw limit; }, new AbortController().signal);
  retained.push(scoped);
  const before = client.requests.length;
  try { await readFuseFile(scoped, "/nested/file"); throw new Error("budget bypassed"); }
  catch (error) { if (error !== limit && (error as { cause?: unknown }).cause !== limit) throw error; }
  if (client.requests.length - before > 1) throw new Error("request escaped budget");
  // UTF-8 byte ordering differs from JavaScript UTF-16 ordering for these keys.
  const ordered = ["a", "é", "\ue000", "😀"];
  const paginated = new MockS3Client({ buckets: ["ordered"], pageSize: 1 });
  for (const key of [...ordered].reverse()) {
    await paginated.putObject({ Bucket: "ordered", Key: key, Body: Uint8Array.of(255) });
  }
  const listed: string[] = [];
  let token: string | undefined;
  do {
    const page = await paginated.listObjectsV2({ Bucket: "ordered", ...(token ? { ContinuationToken: token } : {}) });
    for (const object of page.Contents ?? []) {
      if (object.Key === undefined) throw new Error("mock listing omitted an object key");
      listed.push(object.Key);
    }
    token = page.NextContinuationToken;
  } while (token);
  if (JSON.stringify(listed) !== JSON.stringify(ordered)) throw new Error("mock UTF-8 pagination order failed");
  const orderedFs = createS3FuseFileSystem({ bucket: "ordered", transport: paginated });
  retained.push(orderedFs);
  const names = (await readFuseDirectory(orderedFs, "/")).map(entry => new TextDecoder().decode(entry.name));
  if (JSON.stringify(names) !== JSON.stringify(ordered)) throw new Error("filesystem UTF-8 listing order failed");
  if ("Buffer" in globalThis) throw new Error("listing installed a Buffer global");
  return true;
  } finally { for (const core of retained.reverse()) await core.destroy(); }
}
