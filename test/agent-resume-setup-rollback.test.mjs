import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess,{spawnSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {core,readAgentMeta,writeAgentMeta,skip} from './core-agent-support.mjs';
import {agentMetadataPath} from '../dist/agent-shared.js';
import {readAgentLifecycle,readAgentResumeAttempt} from '../dist/agent-lifecycle.js';
import {SOCK,SOCKDIR,WIN_NS,resolveTmux,psmuxBin} from '../dist/tmux-runtime.js';

const native=(...args)=>process.platform==='win32'?spawnSync(psmuxBin(),['-L',WIN_NS,...args],{encoding:'utf8'})
  :spawnSync(resolveTmux(),['-S',SOCK,...args],{encoding:'utf8'});

test('managed resume removes a native whose synchronous log setup fails while retaining the old conversation',
 {skip,timeout:15000},async t=>{
  const name='resume_setup_rollback';
  core.openSession('resume_setup_anchor');
  await core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME,
    model:'claude-sonnet-4-5',reasoning_effort:'high'});
  t.after(()=>core.closeSession('resume_setup_anchor'));
  const previous=readAgentMeta(name);
  previous.vendor_session_id='11111111-2222-4333-8444-555555555555';
  writeAgentMeta(name,previous);
  const oldFile=agentMetadataPath(name,previous.launch_id);
  const oldBody=fs.readFileSync(oldFile,'utf8');
  assert.equal(native('kill-session','-t',name).status,0);

  const write=fs.writeFileSync,log=path.join(SOCKDIR,`${name}.log`);
  let injected=false;
  t.mock.method(fs,'writeFileSync',function(file,...args){
    if(String(file)===log){injected=true;throw Object.assign(new Error('fixture resumed log write denied'),{code:'EACCES'});}
    return write(file,...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(core.openAgentWithInitialPrompt('claude',
      {session_name:name,require_existing_resume:true}),/AGENT_RESUME_FAILED/);
  }finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.equal(injected,true,'the resumed native reached its log setup');
  assert.notEqual(native('has-session','-t',name).status,0);
  assert.equal(fs.readFileSync(oldFile,'utf8'),oldBody);
  assert.equal(JSON.parse(fs.readFileSync(oldFile,'utf8')).vendor_session_id,previous.vendor_session_id);
  assert.equal(readAgentLifecycle(previous).state,'hibernated');
  const attempt=readAgentResumeAttempt(previous);
  assert.equal(attempt.state,'failed');
  const failure=JSON.parse(fs.readFileSync(agentMetadataPath(name,attempt.next_launch_id)
    .replace(/\.agent\.json$/,'.resume-failure.json'),'utf8'));
  assert.equal(failure.phase,'native_identity');
  assert.equal(failure.attempt_record,'failed');
});

test('a resume whose birth read fails names the cause and sends nothing',{skip,timeout:15000},async t=>{
  const name='resume_birth_unreadable';
  core.openSession('resume_birth_anchor');
  await core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME,
    model:'claude-sonnet-4-5',reasoning_effort:'high'});
  t.after(()=>core.closeSession('resume_birth_anchor'));
  const previous=readAgentMeta(name);
  previous.vendor_session_id='11111111-2222-4333-8444-555555555555';
  writeAgentMeta(name,previous);
  assert.equal(native('kill-session','-t',name).status,0);
  const read=fs.readFileSync,spawn=childProcess.spawnSync;let created=false;
  t.mock.method(fs,'readFileSync',function(file,...args){
    if(created&&/^\/proc\/\d+\/stat$/.test(String(file)))throw Object.assign(new Error('fixture birth read failed'),{code:'EACCES'});
    return read(file,...args);
  });
  const spawnAsync=childProcess.spawn; // macOS reads the births asynchronously
  t.mock.method(childProcess,'spawn',function(binary,args,options){
    if(created&&String(binary).endsWith('ps')&&args[1]?.endsWith('lstart='))return spawnAsync('/bin/sh',['-c','exit 1'],options);
    return spawnAsync(binary,args,options);
  });
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
    if(created&&((String(binary).endsWith('ps')&&args[1]?.endsWith('lstart='))||String(binary).endsWith('aiterm-process-start.exe')))return {status:1,stdout:'',stderr:'fixture'};
    const result=spawn(binary,args,options);
    if(args.includes('new-session')&&args.includes(name)&&result.status===0)created=true;
    return result;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(core.openAgentWithInitialPrompt('claude',{session_name:name,require_existing_resume:true}),error=>{
      assert.match(error.message,/AGENT_RESUME_FAILED.* native_reason=resume_process_start_unreadable\((code=EACCES|status=1 stdout_bytes=0)\)$/);
      assert.equal(error.resumeFailure.input,'not_sent');
      return true;
    });
  }finally{t.mock.restoreAll();syncBuiltinESMExports();}
});
