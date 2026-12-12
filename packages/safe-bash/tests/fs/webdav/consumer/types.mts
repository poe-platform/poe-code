import type { FuseFileSystem, FuseInode, FsOptions, WebDavFuseOptions } from "@poe-platform/safe-bash";
import { registerFuseIdentity, resolveFuseIdentity } from "@poe-platform/safe-fs/core";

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
  Assert<string extends FuseInode ? false : true>
];
