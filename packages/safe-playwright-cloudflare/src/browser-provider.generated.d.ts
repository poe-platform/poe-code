import type { FuseFileSystem } from '@poe-code/safe-fs/core';

export { acquire, connect } from '@cloudflare/playwright';
export const artifactFileSystem: FuseFileSystem;
/** Copies bytes into the portable provider's protocol payload representation. */
export function prepareFileBytes(bytes: Uint8Array): Uint8Array;
