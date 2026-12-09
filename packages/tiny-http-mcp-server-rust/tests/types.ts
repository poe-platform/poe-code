import {TokenVerificationError,createProtectedResourceMetadataDocument,type ProtectedResourceMetadataOptions,type TokenVerifier,type VerifiedAccessToken,type RequestAuthInfo,type SessionStore} from '../dist/index.js';
import type * as Original from 'tiny-http-mcp-server';
const metadata:ProtectedResourceMetadataOptions={resource:new URL('https://resource.example/mcp'),authorizationServers:['https://auth.example'],scopesSupported:['read']};
createProtectedResourceMetadataDocument(metadata);
new TokenVerificationError({error:'insufficient_scope',scope:['read']});
declare const originalMetadata:Original.ProtectedResourceMetadataOptions;
const compatible:ProtectedResourceMetadataOptions=originalMetadata;
const reverse:Original.ProtectedResourceMetadataOptions=metadata;
declare const token:VerifiedAccessToken;
const originalToken:Original.VerifiedAccessToken=token;
declare const originalVerifier:Original.TokenVerifier;
const verifier:TokenVerifier=originalVerifier;
declare const auth:RequestAuthInfo;
const originalAuth:Original.RequestAuthInfo=auth;
declare const store:SessionStore;
const originalStore:Original.SessionStore=store;
void [compatible,reverse,originalToken,verifier,originalAuth,originalStore];

import {createHttpServer,StreamableHttpTransport,defineSchema,type HttpServer,type HttpTransportOptions} from '../dist/index.js';
const nativeServer=createHttpServer({name:'native',version:'1'}).tool('echo','Echo',defineSchema({value:{type:'string'}}),(args,context)=>{context.signal.throwIfAborted();return args.value;});
const compatibleHttpServer:Original.HttpServer=nativeServer;
declare const oldHttpServer:Original.HttpServer;
const compatibleNativeServer:HttpServer=oldHttpServer;
declare const oldOptions:Original.HttpTransportOptions;
const compatibleOptions:HttpTransportOptions=oldOptions;
const transport=new StreamableHttpTransport(nativeServer,{enableJsonResponse:true});
void [compatibleHttpServer,compatibleNativeServer,compatibleOptions,transport];

const skillHandlers: Original.SkillsHandlers = {
  list: () => ({ skills: [] }),
  get: ({ uri }) => ({ skill: { uri, frontmatter: { name: "demo", description: "Demo" }, resources: "dynamic" } })
};
const skillsHttp: HttpServer = nativeServer.skills(skillHandlers);
const originalSkillsHttp: Original.HttpServer = oldHttpServer.skills(skillHandlers);
void [skillsHttp, originalSkillsHttp];

import {createInMemoryTokenVerifier,type InMemoryAccessTokenInput,type InMemoryTokenVerifier} from '../dist/testing.js';
import type * as OriginalTesting from 'tiny-http-mcp-server/testing';
const issued:InMemoryAccessTokenInput={issuer:'https://issuer.example',audience:['https://resource.example'],scopes:['read'],expiresAt:100};
const originalInput:OriginalTesting.InMemoryAccessTokenInput=issued;
declare const oldInput:OriginalTesting.InMemoryAccessTokenInput;
const nativeInput:InMemoryAccessTokenInput=oldInput;
const nativeVerifier=createInMemoryTokenVerifier({now:()=>10});
const oldTokenVerifier:OriginalTesting.InMemoryTokenVerifier=nativeVerifier;
declare const originalTokenVerifier:OriginalTesting.InMemoryTokenVerifier;
const nativeTokenVerifier:InMemoryTokenVerifier=originalTokenVerifier;
void [originalInput,nativeInput,oldTokenVerifier,nativeTokenVerifier];

import {createTestMcpServer,installInMemoryHttp,nodeFetch} from '../dist/test-support.js';
import type * as OriginalSupport from 'tiny-http-mcp-server/test-support';
const testServer:Original.HttpServer=createTestMcpServer({enableJsonResponse:false,sessionIdGenerator:undefined});
const oldFixtureFactory:typeof OriginalSupport.createTestMcpServer=createTestMcpServer;
const nativeFixtureFactory:typeof createTestMcpServer={} as typeof OriginalSupport.createTestMcpServer;
const oldFetch:typeof OriginalSupport.nodeFetch=nodeFetch;
const oldInstall:typeof OriginalSupport.installInMemoryHttp=installInMemoryHttp;
nodeFetch(new Request('https://resource.example'));
void [testServer,oldFixtureFactory,nativeFixtureFactory,oldFetch,oldInstall];

import {createHttpTestPair,createHttpTestPairWithTinyClient,type HttpTestPair,type TinyHttpTestPair,type TinyHttpRequestLogEntry} from '../dist/testing.js';
declare const sdkPair:HttpTestPair;
const originalSdkPair:OriginalTesting.HttpTestPair=sdkPair;
declare const oldSdkPair:OriginalTesting.HttpTestPair;
const nativeSdkPair:HttpTestPair=oldSdkPair;
declare const tinyPair:TinyHttpTestPair;
const originalTinyPair:OriginalTesting.TinyHttpTestPair=tinyPair;
declare const oldTinyPair:OriginalTesting.TinyHttpTestPair;
const nativeTinyPair:TinyHttpTestPair=oldTinyPair;
const oldPairFactory:typeof OriginalTesting.createHttpTestPair=createHttpTestPair;
const oldTinyPairFactory:typeof OriginalTesting.createHttpTestPairWithTinyClient=createHttpTestPairWithTinyClient;
declare const oldLog:OriginalTesting.TinyHttpRequestLogEntry;
const nativeLog:TinyHttpRequestLogEntry=oldLog;
void [originalSdkPair,nativeSdkPair,originalTinyPair,nativeTinyPair,oldPairFactory,oldTinyPairFactory,nativeLog];

import {runCli,isCliInvocation} from '../dist/cli.js';
import {loadOAuthVerifier} from '../dist/load-oauth-verifier.js';
import type * as OriginalCli from '../../tiny-http-mcp-server/dist/cli.js';
import type * as OriginalLoader from '../../tiny-http-mcp-server/dist/load-oauth-verifier.js';
const compatibleCli:typeof OriginalCli.runCli=runCli;
declare const oldCli:typeof OriginalCli.runCli;
const nativeCli:typeof runCli=oldCli;
const compatibleInvocation:typeof OriginalCli.isCliInvocation=isCliInvocation;
const compatibleLoader:typeof OriginalLoader.loadOAuthVerifier=loadOAuthVerifier;
runCli(['--help'],{createServer:options=>{
 const limit:number|undefined=options.maxSessions;
 // @ts-expect-error CLI server options retain their concrete schema, not any.
 const invalid:string=options.maxSessions;
 void [limit,invalid];return {} as Pick<HttpServer,'listenHttp'>;
}});
void [compatibleCli,nativeCli,compatibleInvocation,compatibleLoader];
