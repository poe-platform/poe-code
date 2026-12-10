import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { reactDom } from '@poe-platform/safe-bash-node-libraries';
import fa from '@poe-platform/safe-bash-node-libraries/react-icons/fa';
import { createNodeCommand } from './index.js';

for(const selection of [reactDom,fa])test('React JSX runtimes share state with '+(selection===fa?'icons':'server rendering'),async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand({libraries:[selection,reactDom]}).execute({
      command:'node',args:['--input-type=module','-e',`
        import React from 'react';import {Fragment,jsx,jsxs} from 'react/jsx-runtime';
        import dev from 'react/jsx-dev-runtime';import {renderToStaticMarkup} from 'react-dom/server';
        const a=require('assert/strict');a.equal(jsx,require('react/jsx-runtime').jsx);a.equal(Fragment,React.Fragment);a.equal(dev.Fragment,React.Fragment);
        a.equal(dev.jsxDEV,undefined); // The selected React packages use production builds.
        function Label(){const [text]=React.useState('café & 日本語');return jsx('span',{children:text});}
        function App(){return jsxs('section',{children:[jsx(Label,{},'label'),jsx(Fragment,{children:jsx('b',{children:'ready'})})]});}
        console.log(renderToStaticMarkup(jsx(App,{})));
        const keyed=jsx('div',{children:'child',ref:undefined},42);a.equal(keyed.key,'42');a.equal(keyed.props.children,'child');
        const imported=await import('react/jsx-runtime');a.equal(imported.jsxs,jsxs);a.equal(imported.default,require('react/jsx-runtime'));
        if(${selection===fa}){const icon=jsx(require('react-icons/fa').FaCheckCircle,{title:'JSX icon'});a.ok(renderToStaticMarkup(icon).includes('JSX icon'));}
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'<section><span>café &amp; 日本語</span><b>ready</b></section>\n');
  } finally {await fs.destroy();}
});
