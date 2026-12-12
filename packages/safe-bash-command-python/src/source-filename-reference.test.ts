import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {createPythonBuildBackend} from './build-backend.js';
import {createPythonBuildEnvironment} from './build-environment.js';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';

const python=process.env.LLM_TEST_PYTHON??'python3';
// Recorded from pip 21.2.4 on CPython 3.11.14 with built-in MIME defaults, excluding host MIME files.
const filenames=[
 ["https://example.test/download","https://example.test/download",[],"download"],
 ["https://example.test/download","https://example.test/download",[["Content-Disposition","attachment; filename=\"project.tar.gz\""]],"project.tar.gz"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename=\"../../project.zip\""]],"project.zip"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename=\"a;b.zip\""]],"a;b.zip"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename=\"界.zip\""]],"界.zip"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename=\"\""]],"download"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename=\"a\\\"b.zip\""]],"a\"b.zip"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename=\"first.zip\"; FILENAME=\"last.tar.gz\""]],"last.tar.gz"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename*=UTF-8''project.zip"]],"download"],
 ["https://example.test/download","https://example.test/download",[["content-disposition","attachment; filename=\"folder/\""]],"download"],
 ["https://example.test/download","https://example.test/download",[["content-type","application/zip"]],"download.zip"],
 ["https://example.test/download","https://example.test/download",[["content-type","application/gzip"]],"download"],
 ["https://example.test/download","https://example.test/download",[["content-type","application/x-gzip"]],"download"],
 ["https://example.test/download","https://example.test/download",[["content-type","application/x-tar"]],"download.tar"],
 ["https://example.test/download","https://example.test/download",[["content-type","application/octet-stream"]],"download.bin"],
 ["https://example.test/download","https://example.test/download",[["content-type","APPLICATION/ZIP"]],"download.zip"],
 ["https://example.test/download","https://example.test/download",[["content-type","application/zip; charset=utf-8"]],"download"],
 ["https://example.test/download","https://cdn.example.test/project.tar.gz",[],"download.gz"],
 ["https://example.test/download","https://cdn.example.test/project.zip?key=value",[],"download.zip?key=value"],
 ["https://example.test/project.tar.gz","https://example.test/project.tar.gz",[],"project.tar.gz"],
 ["https://example.test/%E7%95%8C","https://example.test/%E7%95%8C",[],"界"],
 ["https://example.test/folder/","https://example.test/folder/",[],"folder"],
 ["https://example.test/project.tar.gz","https://cdn.example.test/project.zip?key=value",[],"project.tar.gz"],
 ["https://example.test/project.tar.gz","https://cdn.example.test/project.zip?key=value",[["content-type","application/zip"]],"project.tar.gz"],
 ["https://example.test/project.tar.gz","https://cdn.example.test/project.tar.gz",[["content-disposition","attachment; filename=\"../../project.zip\""]],"project.zip"],
 ["https://example.test/download","https://cdn.example.test/project.tar.gz",[["content-type","application/zip"]],"download.zip"],
 ["https://example.test/download","https://cdn.example.test/project.zip?key=value",[["content-type","application/zip; charset=utf-8"]],"download.zip?key=value"],
 ["https://example.test/%E7%95%8C","https://cdn.example.test/project.zip?key=value",[["content-disposition","attachment; filename=\"\""]],"界.zip?key=value"],
 ["https://example.test/folder/","https://cdn.example.test/project.tar.gz",[["content-disposition","attachment; filename=\"folder/\""]],"folder.gz"]
];
test('download filenames match recorded pip header parsing, MIME preference and redirect fallback',async()=>{
 let pythonBuildBackendProgram='';
 const environment=createPythonBuildEnvironment();
 try{
  await createPythonBuildBackend({environment,createExecutor:()=>({terminate(){},async run(start){
   pythonBuildBackendProgram=start.invocation.args[1]!;
   const send=(value:any)=>start.host!.request({version:1,operation:'call',capability:'python_build',value});
   await send({op:'text',text:'"download"'});await send({op:'done'});return 0;
  }})})({hook:'read_download_filename',source:'https://example.test/download',responseUrl:'https://example.test/download',headers:[]},{fs:createMemoryFuseFileSystem(),cwd:'/',env:{},signal:new AbortController().signal,maxBytes:4096,stdout:{async write(){}},stderr:{async write(){}}});
 }finally{await environment.dispose();}
 const result=spawnSync(python,['-B','-S','-c',String.raw`
import json,sys,types
fixture=json.load(sys.stdin)
program=fixture['program']
for source,redirected,values,expected in fixture['filenames']:
 request=dict(hook='read_download_filename',source=source,responseUrl=redirected,headers=values)
 messages=[]
 def call(capability,message):
  assert capability=='python_build'
  if message['op']=='request':return request
  messages.append(message)
 sys.modules['safe_host']=types.SimpleNamespace(call=call)
 namespace={}
 exec(program,namespace)
 assert messages and messages[-1]==dict(op='done'),(request,messages)
 actual=json.loads(''.join(message['text'] for message in messages[:-1]))
 assert actual==expected,(request,actual,expected)
`],{input:JSON.stringify({program:pythonBuildBackendProgram,filenames}),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
