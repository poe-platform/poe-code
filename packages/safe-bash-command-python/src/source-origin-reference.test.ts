import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {createPythonBuildBackend} from './build-backend.js';
import {createPythonBuildEnvironment} from './build-environment.js';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
const python=process.env.LLM_TEST_PYTHON??'python3';
// Recorded from pip 21.2.4 on CPython 3.11.14, for archive and directory origins.
const origins=[
  [
    "/work/a'(!)* 界",
    "{\"archive_info\": {}, \"url\": \"file:///work/a%27%28%21%29%2A%20%E7%95%8C\"}",
    "{\"dir_info\": {}, \"url\": \"file:///work/a%27%28%21%29%2A%20%E7%95%8C\"}"
  ],
  [
    "file:///source/project",
    "{\"archive_info\": {}, \"url\": \"file:///source/project\"}",
    "{\"dir_info\": {}, \"url\": \"file:///source/project\"}"
  ],
  [
    "file:///source/project.zip",
    "{\"archive_info\": {}, \"url\": \"file:///source/project.zip\"}",
    "{\"dir_info\": {}, \"url\": \"file:///source/project.zip\"}"
  ],
  [
    "file:///source/a%20b.zip#subdirectory=nested%20path",
    "{\"archive_info\": {}, \"subdirectory\": \"nested%20path\", \"url\": \"file:///source/a%20b.zip\"}",
    "{\"dir_info\": {}, \"subdirectory\": \"nested%20path\", \"url\": \"file:///source/a%20b.zip\"}"
  ],
  [
    "https://example.test/source.zip#sha256=abc123",
    "{\"archive_info\": {\"hash\": \"sha256=abc123\"}, \"url\": \"https://example.test/source.zip\"}",
    "{\"dir_info\": {}, \"url\": \"https://example.test/source.zip\"}"
  ],
  [
    "https://example.test/source.zip#md5=abc&sha256=def",
    "{\"archive_info\": {\"hash\": \"md5=abc\"}, \"url\": \"https://example.test/source.zip\"}",
    "{\"dir_info\": {}, \"url\": \"https://example.test/source.zip\"}"
  ],
  [
    "https://example.test/source.zip?sha1=abc#subdirectory=first&subdirectory=second",
    "{\"archive_info\": {\"hash\": \"sha1=abc\"}, \"subdirectory\": \"first\", \"url\": \"https://example.test/source.zip?sha1=abc\"}",
    "{\"dir_info\": {}, \"subdirectory\": \"first\", \"url\": \"https://example.test/source.zip?sha1=abc\"}"
  ],
  [
    "https://example.test/source.zip#sha256=ABC",
    "{\"archive_info\": {}, \"url\": \"https://example.test/source.zip\"}",
    "{\"dir_info\": {}, \"url\": \"https://example.test/source.zip\"}"
  ],
  [
    "https://example.test/source.zip#sha256=abcZZ",
    "{\"archive_info\": {\"hash\": \"sha256=abc\"}, \"url\": \"https://example.test/source.zip\"}",
    "{\"dir_info\": {}, \"url\": \"https://example.test/source.zip\"}"
  ],
  [
    "https://user:synthetic@example.test/source.zip#subdirectory=",
    "{\"archive_info\": {}, \"subdirectory\": \"\", \"url\": \"https://example.test/source.zip\"}",
    "{\"dir_info\": {}, \"subdirectory\": \"\", \"url\": \"https://example.test/source.zip\"}"
  ],
  [
    "https://${USER}:${TOKEN}@example.test/source.zip",
    "{\"archive_info\": {}, \"url\": \"https://${USER}:${TOKEN}@example.test/source.zip\"}",
    "{\"dir_info\": {}, \"url\": \"https://${USER}:${TOKEN}@example.test/source.zip\"}"
  ],
  [
    "https://user:${TOKEN}@example.test/source.zip",
    "{\"archive_info\": {}, \"url\": \"https://example.test/source.zip\"}",
    "{\"dir_info\": {}, \"url\": \"https://example.test/source.zip\"}"
  ]
];
test('source provenance matches recorded pip PEP 610 URLs, hashes, subdirectories and authentication redaction',async()=>{
 let pythonBuildBackendProgram='';
 const environment=createPythonBuildEnvironment();
 try{
  await createPythonBuildBackend({environment,createExecutor:()=>({terminate(){},async run(start){
   pythonBuildBackendProgram=start.invocation.args[1]!;
   const send=(value:any)=>start.host!.request({version:1,operation:'call',capability:'python_build',value});
   await send({op:'text',text:'"download"'});await send({op:'done'});return 0;
  }})})({hook:'read_source_origin',source:'/source',directory:true},{fs:createMemoryFuseFileSystem(),cwd:'/',env:{},signal:new AbortController().signal,maxBytes:4096,stdout:{async write(){}},stderr:{async write(){}}});
 }finally{await environment.dispose();}
 const result=spawnSync(python,['-B','-S','-c',String.raw`
import json,sys,types
fixture=json.load(sys.stdin)
program=fixture['program']
for directory in [False,True]:
 for source,archive_origin,directory_origin in fixture['origins']:
  expected=directory_origin if directory else archive_origin
  request=dict(hook='read_source_origin',source=source,directory=directory);messages=[]
  def send(capability,message):
   if message['op']=='request':return request
   messages.append(message)
  sys.modules['safe_host']=types.SimpleNamespace(call=send)
  exec(program,{})
  assert messages and messages[-1]==dict(op='done'),(request,messages)
  actual=json.loads(''.join(message['text'] for message in messages[:-1]))
  assert actual==expected,(request,actual,expected)
`],{input:JSON.stringify({program:pythonBuildBackendProgram,origins}),encoding:'utf8',timeout:5000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
});
