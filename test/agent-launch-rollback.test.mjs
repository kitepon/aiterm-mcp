import './seat-env.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {core,skip,agentStateDir} from './core-agent-support.mjs';
import {SOCKDIR, SOCK, WIN_NS, resolveTmux, psmuxBin, paneCommandArgs, NATIVE_PANE_FORMAT} from '../dist/tmux-runtime.js';

const win=process.platform==='win32';
// The conditional wrapper quotes its inner command with ' on POSIX and " on psmux.
const inner=(args,command)=>args.some(arg=>new RegExp(`^['"]${command}['"]`).test(String(arg)));

// psmux takes the environment on new-session itself; the registered-keys option is written on POSIX only.
for(const fault of ['identity','server_identity','log','offset',...(win?[]:['environment']),'marker','marker_ack','rename','pipe'])test(`failed native setup rolls back ${fault} and permits the same name`,{skip},async t=>{
  const name=`rollback_${fault}`,spawn=childProcess.spawnSync,write=fs.writeFileSync,read=fs.readFileSync;
  let pane=null,serverPid=null,injected=false;
  t.mock.method(fs,'writeFileSync',function(file,...args){
    if((fault==='log'||fault==='offset')&&String(file)===path.join(SOCKDIR,`${name}.${fault}`)){
      injected=true;throw Object.assign(new Error(`fixture ${fault} write failed`),{code:'EACCES'});
    }
    return write(file,...args);
  });
  t.mock.method(fs,'readFileSync',function(file,...args){
    if(['identity','server_identity'].includes(fault)&&pane!==null&&String(file)===`/proc/${pane}/stat`){
      injected=true;throw Object.assign(new Error('fixture birth read failed'),{code:'EACCES'});
    }
    return read(file,...args);
  });
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
    if(['identity','server_identity'].includes(fault)&&pane!==null&&((String(binary).endsWith('ps')&&args[1]?.endsWith('lstart=')&&args[3].split(',').includes(String(pane)))
      ||(String(binary).endsWith('aiterm-process-start.exe')&&args.includes(String(pane))))){
      injected=true;return {status:1,stdout:'',stderr:'fixture birth read failed'};
    }
    if((fault==='environment'&&args.some(arg=>String(arg).includes('@aiterm_env_keys')))
      ||(fault==='marker'&&args.some(arg=>String(arg).includes('@aiterm_create_token')))
      ||(fault==='rename'&&inner(args,'set-window-option'))
      ||(fault==='pipe'&&inner(args,'pipe-pane'))){
      // Do not intercept the rollback condition, which also mentions the marker.
      if(fault!=='marker'||inner(args,'set-option')){
        injected=true;return {status:1,stdout:'',stderr:`fixture ${fault} registration failed`};
      }
    }
    const result=spawn(binary,args,options);
    if(args.includes('new-session')&&args.includes(name)&&result.status===0){
      const receipt=result.stdout.trim().split(/\s+/);
      serverPid=Number(receipt[2]);pane=Number(receipt[fault==='server_identity'?2:4]);
    }
    if(fault==='marker_ack'&&inner(args,'set-option')&&args.some(arg=>String(arg).includes('@aiterm_create_token'))){
      injected=true;return {...result,status:1,stderr:'fixture marker acknowledgement failed'};
    }
    return result;
  });
  syncBuiltinESMExports();
  let failure;
  try{await core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME});}
  catch(error){failure=error;}
  finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.ok(failure,'setup failure must be returned');
  assert.equal(injected,true,'the requested fault was exercised');
  // psmux holds the session name until its server exits, so the rollback returns only after that.
  if(win)assert.throws(()=>process.kill(serverPid,0),{code:'ESRCH'},'the rolled back psmux server has exited');
  // R18: the name is proven absent, so a fresh launch answers not-started with its cause and never the resume code.
  assert.match(failure.message,/^AGENT_LAUNCH_NOT_STARTED: /);
  assert.doesNotMatch(failure.message,/AGENT_RESUME_UNCONFIRMED|creation_rollback_unconfirmed/);
  assert.deepEqual(failure.launchNotStarted,{harness:'claude-code'});
  if(['identity','server_identity'].includes(fault))
    assert.match(failure.message,/ native_reason=creation_process_start_unreadable\((code=EACCES|status=1 stdout_bytes=0)\)/);
  if(['marker','marker_ack'].includes(fault))
    assert.match(failure.message,new RegExp(`native_reason=creation_command_failed\\(set-option; rc=1 fixture marker ${fault==='marker'?'registration':'acknowledgement'} failed\\)`));
  if(fault==='rename')assert.match(failure.message,/native_reason=creation_command_failed\(set-window-option; rc=1 fixture rename registration failed\)/);
  assert.equal(core.listSessionsResult().sessions.some(row=>row.session_id===name),false,'no named native remnant');
  assert.equal((await core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME}))[0],name);
  core.closeSession(name);
});

for(const state of ['absent','present'])test(`a failed close ${state==='present'?'is unconfirmed while the created native remains':'is finished when the created native is already gone'}`,{skip},async t=>{
  const name=`rollback_close_${state}`,spawn=childProcess.spawnSync,write=fs.writeFileSync;
  const native=win?psmuxBin():resolveTmux(),prefix=win?['-L',WIN_NS]:['-S',SOCK];
  core.openSession(`rollback_close_anchor_${state}`);
  t.mock.method(fs,'writeFileSync',function(file,...args){
    if(String(file)===path.join(SOCKDIR,`${name}.log`))throw new Error('fixture setup failed');
    return write(file,...args);
  });
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
    if(args.includes('if-shell')&&inner(args,'kill-session')){
      if(state==='absent')assert.equal(spawn(native,[...prefix,'kill-session','-t',name],{encoding:'utf8'}).status,0);
      else return {status:1,stdout:'',stderr:'fixture close failed'};
    }
    return spawn(binary,args,options);
  });
  syncBuiltinESMExports();
  let failure;
  try{await core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME});}
  catch(error){failure=error;}
  finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.match(failure.message,/fixture setup failed/);
  assert.equal(/creation_rollback_unconfirmed/.test(failure.message),state==='present');
  assert.equal(/^AGENT_LAUNCH_NOT_STARTED: /.test(failure.message),state==='absent');
  assert.equal(failure.launchNotStarted!==undefined,state==='absent','a remaining native is never reported as not started');
  assert.equal(spawn(native,[...prefix,'has-session','-t',name],{encoding:'utf8'}).status===0,state==='present');
  if(state==='present')core.closeSession(name);
  core.closeSession(`rollback_close_anchor_${state}`);
});

for(const when of ['created','rollback'])test(`a same-name replacement survives at ${when}`,{skip},async t=>{
  const name=`rollback_replaced_${when}`,spawn=childProcess.spawnSync,write=fs.writeFileSync;
  const native=win?psmuxBin():resolveTmux(),prefix=win?['-L',WIN_NS]:['-S',SOCK];
  let replaced=false;
  // Keep the server alive so POSIX native IDs remain distinct across the replacement.
  core.openSession(`rollback_anchor_${when}`);
  const replace=()=>{
    replaced=true;
    assert.equal(spawn(native,[...prefix,'kill-session','-t',name],{encoding:'utf8'}).status,0);
    assert.equal(spawn(native,[...prefix,'new-session','-d','-s',name,...paneCommandArgs(win?'pwsh':'bash')],{encoding:'utf8'}).status,0);
    write(path.join(SOCKDIR,`${name}.log`),'replacement-owned-log');
  };
  t.mock.method(fs,'writeFileSync',function(file,...args){
    if(when==='rollback'&&String(file)===path.join(SOCKDIR,`${name}.log`))throw new Error('fixture setup failed');
    return write(file,...args);
  });
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
    if(when==='rollback'&&!replaced&&args.includes('if-shell')&&inner(args,'kill-session'))replace();
    const result=spawn(binary,args,options);
    if(when==='created'&&!replaced&&args.includes('new-session')&&args.includes(name)&&result.status===0)replace();
    return result;
  });
  syncBuiltinESMExports();
  try{await assert.rejects(async () => core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME}),
    error=>error.launchNotStarted===undefined&&!/^AGENT_(?:LAUNCH_NOT_STARTED|RESUME_UNCONFIRMED): /.test(error.message));}
  finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.equal(replaced,true);
  assert.equal(spawn(native,[...prefix,'has-session','-t',name],{encoding:'utf8'}).status,0,'replacement is not closed');
  assert.equal(fs.readFileSync(path.join(SOCKDIR,`${name}.log`),'utf8'),'replacement-owned-log');
  core.closeSession(name);core.closeSession(`rollback_anchor_${when}`);
});

// R18: until the launch command is submitted with Enter, a failure closes the created native by its creation token
// (no OS birth read) and is "not started". Identity reads fail before the paste, or on the Enter right after it.
for(const [label,blankReads,afterPaste,closeFails] of [['transient',4,false],['persistent',Infinity,false],
  ['typed',4,true],['unsubmitted',Infinity,true],['unclosable',Infinity,true,true]])
test(`an unreadable identity before the launch Enter rolls back by creation token: ${label}`,{skip:skip||win},async t=>{
  const name=`preinput_${label}`,spawn=childProcess.spawnSync;
  let left=blankReads,pasted=false,refused=false,entered=false;
  core.openSession(`preinput_anchor_${label}`);
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
    if(args.includes('display-message')&&args.includes(NATIVE_PANE_FORMAT)&&left>0
      &&(refused||(pasted||!afterPaste)&&new Error().stack.includes('verifyAgentResumeNative'))){
      refused=true;left--;return {status:0,stdout:'\t\t\t\t\t0\n',stderr:''};
    }
    if(args.some(arg=>String(arg).includes('paste-buffer')))pasted=true;
    if(args.some(arg=>/send-keys.*Enter/.test(String(arg))))entered=true;
    if(closeFails&&inner(args,'kill-session'))return {status:1,stdout:'',stderr:'fixture close failed'};
    return spawn(binary,args,options);
  });
  syncBuiltinESMExports();
  let failure;
  try{await core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME});}
  catch(error){failure=error;}
  finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.equal(refused,true);
  assert.equal(entered,false,'the launch command was never submitted');
  const present=spawn(resolveTmux(),['-S',SOCK,'has-session','-t',`=${name}`],{encoding:'utf8'}).status===0;
  const records=fs.readdirSync(agentStateDir()).filter(file=>file.startsWith(`${name}.`)&&file.endsWith('.agent.json'));
  assert.equal(failure.telemetryCode,undefined);
  if(closeFails){
    assert.equal(failure.launchNotStarted,undefined,'a remaining terminal is never "not started"');
    assert.match(failure.message,/^AGENT_(?:LAUNCH|RESUME)_UNCONFIRMED: /);
    assert.equal(present,true);
    assert.equal(records.length,1,'the metadata of a remaining terminal is kept');
    core.closeSession(name);
  }else{
    assert.match(failure.message,/^AGENT_LAUNCH_NOT_STARTED: /);
    assert.deepEqual(failure.launchNotStarted,{harness:'claude-code'});
    assert.equal(present,false);
    assert.deepEqual(records,[]);
    assert.equal(fs.existsSync(path.join(SOCKDIR,`${name}.log`)),false);
  }
  core.closeSession(`preinput_anchor_${label}`);
});

test('a failure after the launch Enter is never "not started"',{skip:skip||win},async t=>{
  const name='postinput_enter',spawn=childProcess.spawnSync;
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
    if(args.some(arg=>/send-keys.*Enter/.test(String(arg))))return {status:1,stdout:'',stderr:'fixture enter failed'};
    return spawn(binary,args,options);
  });
  syncBuiltinESMExports();
  let failure;
  try{await core.openAgent('claude',{session_name:name,agent_done:true,cwd:process.env.HOME});}
  catch(error){failure=error;}
  finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.match(failure.message,/fixture enter failed/);
  assert.equal(failure.launchNotStarted,undefined);
  assert.equal(failure.telemetryCode,'AITERM.VENDOR_LAUNCHER_FAILED');
});
