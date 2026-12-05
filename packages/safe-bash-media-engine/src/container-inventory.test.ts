import {readFile, readdir, stat} from 'node:fs/promises';
import {posix} from 'node:path';
import ts from 'typescript';
import {Volume} from 'memfs';
import {expect, it} from 'vitest';

it('loads the disposable image inventory receipt with only its copied runtime modules', async()=>{
 const root=new URL('../../../',import.meta.url);
 const dockerfile=await readFile(new URL('packages/safe-bash-media-engine/server/Dockerfile',root),'utf8');
 const stages=new Map<string,{base:string;lines:string[]}>();let selected='';
 for(const line of dockerfile.split('\n')){
  const tokens=line.split(' ').filter(Boolean);
  if(tokens[0]==='FROM'){
   selected=tokens[tokens.length-1];
   stages.set(selected,{base:tokens[tokens.length-3],lines:[]});
  }else stages.get(selected)?.lines.push(line);
 }
 const inherited:string[]=[];
 while(stages.has(selected)){
  const stage=stages.get(selected)!;inherited.unshift(...stage.lines);selected=stage.base;
 }
 const volume=new Volume();
 async function copy(source:URL,destination:string){
  if((await stat(source)).isDirectory()){
   volume.mkdirSync(destination,{recursive:true});
   const directory=new URL(source.href.endsWith('/')?source.href:source.href+'/');
   for(const name of await readdir(source))await copy(new URL(encodeURIComponent(name),directory),posix.join(destination,name));
  }else{
   volume.mkdirSync(posix.dirname(destination),{recursive:true});
   volume.writeFileSync(destination,await readFile(source));
  }
 }
 for(const line of inherited){
  const [instruction,source,destination]=line.split(' ');
  if(instruction!=='COPY')continue;
  await copy(new URL(source,root),destination);
 }
 const visited=new Set<string>();
 function link(path:string){
  if(visited.has(path))return;visited.add(path);
  const source=ts.createSourceFile(path,volume.readFileSync(path,'utf8') as string,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  for(const statement of source.statements){
   if(!ts.isImportDeclaration(statement)&&!ts.isExportDeclaration(statement))continue;
   const specifier=statement.moduleSpecifier;if(!specifier||!ts.isStringLiteral(specifier))continue;
   const name=specifier.text;if(name.startsWith('node:'))continue;
   let target=posix.resolve(posix.dirname(path),name);
   if(name.startsWith('#')){
     let packageRoot=posix.dirname(path);
     while(!volume.existsSync(packageRoot+'/package.json')){
      if(packageRoot==='/')throw new Error('Missing package scope for '+name);
      packageRoot=posix.dirname(packageRoot);
     }
     const manifest=JSON.parse(volume.readFileSync(packageRoot+'/package.json','utf8') as string);
     const entry=manifest.imports[name];target=posix.resolve(packageRoot,typeof entry==='string'?entry:entry.node??entry.import??entry.default);
   }else if(!name.startsWith('.')){
     const parts=name.split('/'),count=name.startsWith('@')?2:1;
     const packageRoot='/app/node_modules/'+parts.slice(0,count).join('/');
     const manifest=JSON.parse(volume.readFileSync(packageRoot+'/package.json','utf8') as string);
     const key=parts.length===count?'.':'./'+parts.slice(count).join('/');
     const entry=manifest.exports[key];target=posix.resolve(packageRoot,typeof entry==='string'?entry:entry.node??entry.import??entry.default);
   }
   link(target);
  }
 }
 link('/app/build-receipt.js');
 expect(visited.size).toBeGreaterThan(1);
 expect(visited.has('/app/node_modules/safe-bash-checksum-engine/dist/wasm.js')).toBe(true);
});
