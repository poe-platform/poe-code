import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { DownloadResult, UploadResult } from "./types.js";
export type { DownloadResult, UploadResult } from "./types.js";
export interface WorkspaceTransferEnv {
    cwd: string;
    uploadDir: string;
    workspaceDir?: string;
    fs?: FuseFileSystem;
    remoteFs?: FuseFileSystem;
}
export interface WorkspaceTransferOptions {
    runner?: WorkspaceTransferRunnerOptions;
    uploadMaxFileMb?: number;
    workspaceExclude?: string[];
    warn?: (message: string) => void;
}
export interface WorkspaceTransferRunnerOptions {
    upload_max_file_mb?: number;
    workspace?: {
        exclude?: string[];
    };
}
export interface WorkspaceDownloadOptions {
    conflictPolicy: "refuse" | "overwrite";
}
export declare function uploadWorkspace(env: WorkspaceTransferEnv, opts: WorkspaceTransferOptions): Promise<UploadResult>;
export declare function downloadWorkspace(env: WorkspaceTransferEnv, opts: WorkspaceDownloadOptions): Promise<DownloadResult>;
