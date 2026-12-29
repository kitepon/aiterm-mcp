import './seat-env.mjs';
// native-runtime.md creation flow: receipt -> awaited births -> command. No answer means nothing typed and the native closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess,{spawnSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {core,skip} from './core-agent-support.mjs';
import {SOCK,resolveTmux} from '../dist/tmux-runtime.js';

const tmux=(...args)=>spawnSync(resolveTmux(),['-S',SOCK,...args],{encoding:'utf8'});

test('a fresh launch whose birth read gets no answer types nothing and leaves no seat; the next launch works',
 {skip:process.platform==='win32'?'POSIX tmux fixture':skip,timeout:60000},async t=>{
  const name='darwin_unread_birth';
  core.openSession('darwin_birth_anchor');
  t.after(()=>core.killAll());
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{...platform,value:'darwin'});
  t.after(()=>Object.defineProperty(process,'platform',platform));
  const spawn=childProcess.spawn,sync=childProcess.spawnSync;const typed=[];let unanswered=true;
  t.mock.method(childProcess,'spawn',function(binary,args,options){
   if(unanswered&&binary==='/bin/ps'&&args[1]==='pid=,lstart=')return spawn('/bin/sh',['-c','kill -9 $$'],options);
   return spawn(binary,args,options);
  });
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
   if(Array.isArray(args)&&/send-keys|paste-buffer/.test(args.join(' ')))typed.push(args);
   return sync(binary,args,options);
  });
  syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const launch=()=>core.openAgentWithInitialPrompt('claude',{session_name:name,cwd:process.env.HOME,
   model:'claude-sonnet-4-5',reasoning_effort:'high'});
  await assert.rejects(launch(),/AGENT_LAUNCH_NOT_STARTED.*creation_process_start_unreadable\(signal=SIGKILL/);
  assert.deepEqual(typed,[],'nothing was typed');
  assert.notEqual(tmux('has-session','-t',`=${name}`).status,0,'the native was closed');
  unanswered=false;
  const [sid]=await launch();
  assert.equal(sid,name);
  assert.ok(typed.length>0,'the detector sees the typed launch line');
});
