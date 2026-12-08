import type {FuseInode} from '@poe-code/safe-fs/runtime-core';
import type {CommandContext} from 'safe-bash-contracts';
import {openPythonPackageFile} from './package-file.js';
import {extractPythonSourceZipFile} from './source-zip-extract.js';

export interface PythonSourceArchiveContext extends CommandContext {readonly destinationRoot?:FuseInode}

export interface PythonSourceArchiveMetadata {
 /** Native download filename; metadata only, never a staging path. */
 readonly filename:string;
 readonly contentType?:string;
}

/** Extract a source ZIP into an owned, confined build directory using pip's flattening policy. */
export async function extractPythonSourceZip(source:string,directory:string,maxBytes:number,context:PythonSourceArchiveContext,metadata?:PythonSourceArchiveMetadata):Promise<void>{
 if(maxBytes!==Infinity&&(!Number.isSafeInteger(maxBytes)||maxBytes<0))throw new RangeError('Invalid Python source archive size limit');
 const input=await openPythonPackageFile(context,source,maxBytes);
 if(!input)throw new Error('Python source archives require retained reads');
 await extractPythonSourceZipFile(input,directory,maxBytes,context,undefined,!(metadata?.filename??source).endsWith('.whl'));
}
