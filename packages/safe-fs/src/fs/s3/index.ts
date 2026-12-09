export { S3FileSystem, S3RenameError } from "./filesystem.js";
export type { S3FileSystemOptions } from "./filesystem.js";
export { createS3FuseFileSystem } from "./fuse.js";
export type { S3FuseOptions } from "./fuse.js";
export { createS3NamespaceFileSystem } from './namespace.js';
export type { S3NamespaceOptions } from './namespace.js';
export { MockS3Client } from "./mock.js";
export type { MockS3ClientOptions, MockS3Operation, MockS3Request } from "./mock.js";
export { createS3Transport, encodeCopySource, S3ServiceError } from "./transport.js";
export type {
  S3Body, S3Client, S3CopyInput, S3CopyOutput, S3DeleteInput, S3GetOutput,
  S3HeadOutput, S3ListInput, S3ListOutput, S3ObjectInput, S3ObjectSummary,
  S3PutInput, S3RequestOptions, S3Transport, S3TransportCapabilities,
} from "./transport.js";
