import type { FuseFileSystem, FuseInode, FsOptions, WebDavFuseOptions, collectBytes, linkFusePath, readFuseFileStream, readlinkFusePath, symlinkFusePath } from "@poe-platform/safe-bash";
import { registerFuseIdentity, resolveFuseIdentity } from "@poe-platform/safe-fs/core";
import type { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";

type Assert<Condition extends true> = Condition;
type Equal<Left, Right> = (<Value>() => Value extends Left ? 1 : 2) extends
  (<Value>() => Value extends Right ? 1 : 2) ? true : false;
type Resolver = Parameters<typeof registerFuseIdentity>[1];
type Comparison = NonNullable<FuseFileSystem["sameInode"]>;

export type PublicComparisonTypeAssertions = [
  Assert<"compareEntry" extends keyof WebDavFuseOptions ? false : true>,
  Assert<"compareEntry" extends keyof FuseFileSystem ? false : true>,
  Assert<Equal<Parameters<Resolver>, [ino: FuseInode, options: FsOptions]>>,
  Assert<Equal<Awaited<ReturnType<Resolver>>, Awaited<ReturnType<typeof resolveFuseIdentity>>>>,
  Assert<Equal<Parameters<Comparison>, [ino: FuseInode, other: FuseInode, options?: FsOptions | undefined]>>,
  Assert<Equal<ReturnType<Comparison>, Promise<boolean | undefined>>>,
  Assert<string extends FuseInode ? false : true>,
  Assert<[FuseFileSystem, string, string] extends Parameters<typeof linkFusePath> ? true : false>,
  Assert<Equal<ReturnType<typeof linkFusePath>, Promise<void>>>,
  Assert<[FuseFileSystem, string, string] extends Parameters<typeof symlinkFusePath> ? true : false>,
  Assert<Equal<ReturnType<typeof symlinkFusePath>, Promise<void>>>,
  Assert<Equal<ReturnType<typeof readlinkFusePath>, Promise<string>>>,
  Assert<Equal<ReturnType<typeof readFuseFileStream>, AsyncGenerator<Uint8Array>>>,
  Assert<Equal<NonNullable<Parameters<typeof readFuseFileStream>[2]>["start"], number | undefined>>,
  Assert<Equal<NonNullable<Parameters<typeof readFuseFileStream>[2]>["endExclusive"], number | undefined>>,
  Assert<Equal<NonNullable<Parameters<typeof readFuseFileStream>[2]>["chunkSize"], number | undefined>>,
  Assert<Equal<NonNullable<Parameters<typeof readFuseFileStream>[2]>["signal"], AbortSignal | undefined>>,
  Assert<Equal<ReturnType<typeof collectBytes>, Promise<Uint8Array>>>,
  Assert<Equal<Parameters<typeof collectBytes>[1]["maxBytes"], number | undefined>>,
  Assert<[string] extends Parameters<typeof openRealFuseFileSystem> ? true : false>,
  Assert<Equal<ReturnType<typeof openRealFuseFileSystem>, Promise<FuseFileSystem>>>
];
