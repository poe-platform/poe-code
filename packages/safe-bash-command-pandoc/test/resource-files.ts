import {
  mkdirFusePath, readFuseFile, readFuseFileStream, statFusePath, writeFuseFile, type FuseFileSystem
} from "@poe-code/safe-fs/core";
import type { ResourceFileSystem } from "../src/types.js";

export function resourceFilesFor(fs: FuseFileSystem): ResourceFileSystem {
  return {
    lstat: (path, options) => statFusePath(fs, path, { ...options, followFinal: false }),
    readFile: (path, options) => readFuseFile(fs, path, options),
    readStream: (path, options) => readFuseFileStream(fs, path, options),
    async mkdir(path, options) { await mkdirFusePath(fs, path, options); },
    writeFile: (path, bytes, options) => writeFuseFile(fs, path, bytes, options),
    writeStream: (path, chunks, options) => writeFuseFile(fs, path, chunks, options)
  };
}
