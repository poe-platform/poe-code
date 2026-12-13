import * as native from '../dist/index.js';
import * as sdk from '@poe-code/config-extends';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs/core';
const fs = createMemoryFuseFileSystem();
void native.findBase('job', ['/bases'], fs);
void native.resolve([], { fs });
void native.resolvePromptDocument({ cwd: '/', filePath: 'job.md', fs });
// @ts-expect-error Configuration must retain the public filesystem contract.
void native.resolve([], { fs: {} });
const parse:typeof sdk.parseDocument=native.parseDocument;
const merge:typeof sdk.mergeLayers=native.mergeLayers;
const discovery:typeof sdk.findBase=native.findBase;
const resolution:typeof sdk.resolve=native.resolve;
const prompt:typeof sdk.resolvePromptDocument=native.resolvePromptDocument;
const nativeDiscovery:typeof native.findBase=sdk.findBase;
const nativeResolution:typeof native.resolve=sdk.resolve;
const nativePrompt:typeof native.resolvePromptDocument=sdk.resolvePromptDocument;
void [parse,merge,discovery,resolution,prompt,nativeDiscovery,nativeResolution,nativePrompt];

const documents:typeof sdk.resolveDocuments=native.resolveDocuments;
const nativeDocuments:typeof native.resolveDocuments=sdk.resolveDocuments;
void [documents,nativeDocuments];
