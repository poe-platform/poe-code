import { FsError, type PlatformErrno, type WebDavFuseOptions, type S3HttpTransportOptions, type FuseFileSystem, type PathLimits } from "../../src/core.js";

type Assert<Condition extends true> = Condition;
export type PortablePathLimitsMatchFilesystem = Assert<NonNullable<FuseFileSystem["pathLimits"]> extends PathLimits ? true : false>;
export type BrowserErrnoIsNotAlwaysNumeric = Assert<undefined extends FsError["errno"] ? true : false>;
export type BrowserErrnoMatchesPublicAlias = Assert<PlatformErrno extends FsError["errno"] ? true : false>;
export type BrowserCodeIsRequired = Assert<undefined extends FsError["code"] ? false : true>;
export type CustomComparisonIsUnavailable = Assert<"compareEntry" extends keyof WebDavFuseOptions ? false : true>;
export type RequestInitIsNotAugmented = Assert<"duplex" extends keyof RequestInit ? false : true>;
export type NodeRequestFactoryIsUnavailable = Assert<NonNullable<S3HttpTransportOptions["request"]> extends never ? true : false>;
