import type {FuseFileSystem} from "@poe-platform/safe-fs/contracts";
import type {ConfigObject} from './index.js';
export function createMockFs(initialFiles?:Record<string,string>,homeDir?:string):Promise<FuseFileSystem>;
export function parseJson(content:string):ConfigObject;
export function serializeJson(value:ConfigObject):string;
export function parseToml(content:string):ConfigObject;
export function serializeToml(value:ConfigObject):string;
export function parseYaml(content:string):ConfigObject;
export function serializeYaml(value:ConfigObject):string;
