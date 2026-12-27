import type { Module } from "./parser.js";

export type SourceRequest = {specifier: string; attributes: Array<[string, string]>};

export type SourceImport = { request: string; attributes?: Array<[string, string]>; imported: string; namespace?: true; local: string };
export type SourceExport = { exported?: string; local?: string; request?: string; attributes?: Array<[string, string]>; imported?: string; namespace?: true };
export type SourceModuleSyntax = {
  moduleRequests: SourceRequest[];
  imports: SourceImport[];
  exports: SourceExport[];
};
export type ParsedSourceModule = SourceModuleSyntax & {
  hasTLA: boolean;
  module: Module;
  requests: string[];
};
