import {mkdirSync,readdirSync,copyFileSync,readFileSync,writeFileSync} from 'node:fs';
import {findPackageJSON} from 'node:module';
import {dirname,join} from 'node:path';
import {rewriteModuleSpecifiers} from '../../../scripts/module-specifiers.mjs';
const root=new URL('../',import.meta.url),dist=new URL('dist/',root),source=new URL('src/',root);
mkdirSync(dist,{recursive:true});
for(const filename of readdirSync(source))if(filename.endsWith('.d.ts'))copyFileSync(new URL(filename,source),new URL(filename,dist));
const transactionSource=join(dirname(findPackageJSON('@poe-code/config-mutations',import.meta.url)),'dist');
for(const filename of ['transaction.js','transaction.d.ts']){
 const source=readFileSync(join(transactionSource,filename),'utf8');
 writeFileSync(new URL(filename,dist),rewriteModuleSpecifiers(filename,source,specifier=>
  specifier.startsWith('@poe-code/safe-fs/')?'@poe-platform/safe-fs/'+specifier.slice('@poe-code/safe-fs/'.length):specifier));
}
const design=new URL('design/',dist),designSource=new URL('../toolcraft-template-rust/src/',root);
mkdirSync(design,{recursive:true});
for(const filename of ['engine.js','data.js'])copyFileSync(new URL(filename,designSource),new URL(filename,design));
