import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {AsyncResource} from 'node:async_hooks';
import * as core from '../dist/core.js';
import {agentMetadataPath,agentEventPath,writeAgentMetadata,ensureStateRoot,publishAgentGeneration} from '../dist/agent-shared.js';
import {loadAgentMetadata} from '../dist/agent-metadata-reader.js';
import {captureCodexResumeProof,codexResumeProofDigest} from '../dist/harnesses/codex.js';
import {agentResumeRecipeDigest,readAgentResumeRecipe,readAgentLifecycle,writeAgentLifecycle,writeAgentResumeAttempt,writeAgentResumeRecipe,readAgentIdleClock,writeAgentIdleClock,retireAgentIdleClock} from '../dist/agent-lifecycle.js';
import {requireExecutionEffectScope,withExecutionEffectScope} from '../dist/execution-effect.js';
import {readDarwinProcessTable,readProcessIdentities,readRuntimeProcesses} from '../dist/process-runtime.js';
import {readAgentActivity} from '../dist/agent-activity.js';
import {deliveryOwnerPrefix} from '../dist/parent-delivery-owners.js';
import {SOCK,resolveTmux,paneCommandArgs} from '../dist/tmux-runtime.js';

const skip=process.platform==='win32'?'POSIX tmux fixture':false;
// core.failedCodexResumeRecipe recovers failed Codex resumes on Linux only (lifecycle-state-ownership.md); elsewhere the call stays unconfirmed.
const linuxOnlyFailedRecovery=process.platform==='linux'?false:'failed Codex recovery is Linux-only';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let serial=0;
async function fixture(t,{recipe=true,resumeEnv=false,resumeBlocked=false,resumeLater=false,resumeBusy=false,seatName,nativeSettings}={}){
 const tag='idle-core-'+ ++serial,bin=join(process.env.HOME,tag+'-codex.sh'),driver=join(process.env.HOME,tag+'-driver.mjs');
 const keys=join(process.env.HOME,tag+'-input'),spawnFlag=join(process.env.HOME,tag+'-spawn'),spawned=join(process.env.HOME,tag+'-spawned');
 fs.mkdirSync(process.env.CODEX_HOME,{recursive:true});
 fs.writeFileSync(bin,`#!/bin/sh\n'${process.execPath.replaceAll("'","'\\''")}' '${driver}' "$@"\n`,{mode:0o700});
 fs.writeFileSync(driver,`import fs from 'node:fs';import {spawn} from 'node:child_process';
let line='',added=false,menu=false,query='';
let selected;const reset=()=>selected={'model-with-reasoning':true,'current-dir':true,'thread-name':true,'fast-mode':false,...(${JSON.stringify(resumeLater)}?{'thread-id':false}:{})};reset();
const settings=${JSON.stringify(nativeSettings??{model:'fixture-model',effort:'high',fast:false})};
fs.appendFileSync(${JSON.stringify(keys+'-launches')},JSON.stringify({argv:process.argv.slice(2),cwd:process.cwd(),room:process.env.PEERTABLE_ROOM??null,member:process.env.PEERTABLE_MEMBER??null,unset:process.env.AITERM_TEST_UNSET??null})+'\\n');
${resumeBlocked?'if(process.argv.includes("resume"))process.exit(0);':''}
let delayed=process.argv.includes('resume')&&${JSON.stringify(resumeLater)};
const resumedBusy=process.argv.includes('resume')?${JSON.stringify(resumeBusy)}:false;
if(resumedBusy==='bound'){
 const directory=process.env.CODEX_HOME+'/sessions';
 const session=process.argv[process.argv.indexOf('resume')+1];
 const file=fs.readdirSync(directory).find(name=>name.endsWith('-'+session+'.jsonl'));
 fs.appendFileSync(directory+'/'+file,JSON.stringify({timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'task_started',turn_id:'native-queued-turn'}})+'\\n');
}
const draw=()=>{
 if(menu)fs.writeFileSync(${JSON.stringify(keys+'-menu-open')},'1');else fs.rmSync(${JSON.stringify(keys+'-menu-open')},{force:true});
 const model=settings.model+' '+settings.effort+(settings.fast?' Fast':'');
 const footer=[selected['model-with-reasoning']?model:null,selected['current-dir']?process.cwd():null,selected['thread-name']?'thread name':null,selected['fast-mode']?(settings.fast?'Fast':'Standard'):null,selected['thread-id']?process.argv[process.argv.indexOf('resume')+1]:null].filter(Boolean).join(' · ');
 const rows=Object.entries(selected).filter(([id])=>!query||id.includes(query));
 const screen=menu?'Configure Status Line\\nSelect which items to display in the status line.\\n\\n'+(query||'Type to search')+'\\n\\n'+rows.map(([id,on],i)=>(i===0?'› ':'  ')+'['+(on?'x':' ')+'] '+id+'  Current setting').join('\\n')+'\\n\\n'+footer+'\\nspace toggle · ←/→ reorder · enter save · esc cancel'
 : 'OpenAI Codex\\n'+(resumedBusy?'◦ Working (1s • esc to interrupt)\\n':'')+'› '+line+'\\x1b[K\\n  '+model+' · /tmp/proj\\x1b[K\\n\\x1b[J';
 process.stdout.write('\\x1b[H\\x1b[2J'+(delayed?'unknown delayed view':(${resumeBlocked?'process.argv.includes("resume") ? "unknown blocked view" : ':''}screen)));
};
process.stdin.setRawMode(true);process.stdin.resume();draw();
if(resumedBusy)fs.writeFileSync(${JSON.stringify(keys+'-resume-drawn')},'1');
process.stdin.on('data',bytes=>{for(const ch of bytes.toString().replace(/\\x1b\\[20[01]~/g,'')){
 if(ch==='\\x1b'){menu=false;query='';}
 else if(menu){
  if(ch==='\\x7f'||ch==='\\b')query=query.slice(0,-1);
  else if(ch===' '&&query in selected)selected[query]=!selected[query];
  else if(ch==='\\r')throw new Error('fixture refuses saving preview');
  else if(ch>=' ')query+=ch;
 }else if(ch==='\\r'){
  if(line==='/statusline'){menu=true;query='';reset();}else fs.appendFileSync(${JSON.stringify(keys)},line+'\\n');line='';
 }else if(ch>=' '){line+=ch;}}
 fs.writeFileSync(${JSON.stringify(keys+'-draft')},line);draw();});
setInterval(()=>{if(delayed&&fs.existsSync(${JSON.stringify(keys+'-allow-ready')})){delayed=false;draw();}if(!added&&fs.existsSync(${JSON.stringify(spawnFlag)})){
 // Codex exec shape (ADR 0141): [shell, -c, command]; the trailing ':' keeps the shell from exec-ing into node.
 added=true;const child=spawn('/bin/sh',['-c',"'"+process.execPath+"' -e 'setInterval(()=>{},60000)'; :"],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(spawned)},String(child.pid));
}},10);`);
 process.env.CODEX_BIN=bin;core.__testSetAgentTuiReadyStableSamples(1);
 t.after(()=>{core.__testSetAgentTuiReadyStableSamples(null);core.killAll();});
 if(resumeEnv){process.env.PEERTABLE_ROOM="saved room ' $() ; #{pane_id} \\ literal";process.env.PEERTABLE_MEMBER=';';delete process.env.AITERM_TEST_UNSET;}
 const [name]=await core.openAgentWithInitialPrompt('codex',{session_name:seatName??tag,cwd:process.env.HOME,
  ...(resumeEnv?{env_vars:['PEERTABLE_ROOM','PEERTABLE_MEMBER','AITERM_TEST_UNSET']} : {}),...(recipe?{model:'fixture-model',reasoning_effort:'high'}:{})});
 // Exercise service accounts with a noninteractive login shell, independently of the test runner's account.
 assert.equal(spawnSync(resolveTmux(),['-S',SOCK,'set-option','-g','default-shell','/usr/bin/false'],{encoding:'utf8'}).status,0);
 let live;
 for(const until=Date.now()+5000;Date.now()<until;await sleep(40)){
  live=core.observeSession(name,undefined,await readDarwinProcessTable());if(live.state==='idle'&&live.harness_alive===true)break;
 }
 assert.equal(live.state,'idle',JSON.stringify(live));assert.equal(live.harness_alive,true);
 const meta=JSON.parse(fs.readFileSync(agentMetadataPath(name,live.launch_id),'utf8'));
 const ended=new Date(Date.now()-3600000).toISOString();
 meta.created_at=ended;meta.vendor_session_id='11111111-2222-4333-8444-'+String(serial).padStart(12,'0');
 meta.startup_processes=Object.keys(JSON.parse(Buffer.from(live.activity.cursor,'base64url').toString()).processes);
 writeAgentMetadata(meta);
 const directory=join(process.env.CODEX_HOME,'sessions');fs.mkdirSync(directory,{recursive:true});
 const rollout=join(directory,`rollout-${meta.vendor_session_id}.jsonl`);
 const event=(type,extra={})=>({timestamp:ended,type:'event_msg',payload:{type,turn_id:tag,...extra}});
 fs.writeFileSync(rollout,[{type:'session_meta',payload:{id:meta.vendor_session_id,originator:'codex-tui',source:'cli'}},
  {type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:`AITERM_AGENT_LAUNCH_ID=${meta.launch_id}`}]}},
  {type:'turn_context',payload:{model:meta.model,effort:'high'}},event('task_started'),
  {type:'response_item',payload:{type:'message',role:'assistant',phase:'final_answer',internal_chat_message_metadata_passthrough:{turn_id:tag},content:[{type:'output_text',text:'Done'}]}},
  event('task_complete',{last_agent_message:'Done'})].map(JSON.stringify).join('\n')+'\n');
 if(recipe)writeAgentResumeRecipe(meta,{schema:'aiterm.agent-resume.v1',launch_id:meta.launch_id,kind:'codex',
  vendor_session_id:meta.vendor_session_id,executable:bin,cwd:process.env.HOME,configuration_root:process.env.CODEX_HOME,model:meta.model,reasoning_effort:'high',
  fast:meta.fast,environment:{PEERTABLE_ROOM:'artificial',PEERTABLE_MEMBER:'fixture'}});
 const expected={session_id:name,launch_id:meta.launch_id};
 return {name,meta,expected,keys,spawnFlag,spawned,rollout,bin,
  lifecycle:agentMetadataPath(name,meta.launch_id).replace(/\.agent\.json$/,'.lifecycle.json')};
}

// Two sequential hibernate+resume fixtures: 27s on a passing macOS runner, so 30s left no margin and a cancelled
// subtest's cleanup then killed the next test's seat. The budget is for both subtests, not a product deadline.

// Native identity when the macOS birth probe stalls: only an answer can refuse (native-runtime.md). /bin/ps is the darwin reader alone.
for(const [name,reply,reason] of [
 // A ps that never answers: the send goes through on the five tmux ids.
 ['timeout',()=>'exec sleep 30',null],
 ['different birth',args=>args.at(-1).split(',').map(pid=>`echo "${pid} Thu Jan  1 00:00:00 1970"`).join(';'),'native_replaced'],
 ['missing pid',()=>':','identity_unknown'],
 // Different tmux ids refuse without any ps answer.
 ['different ids',()=>'exec sleep 30','native_replaced'],
]){
 // Linux runs the macOS path too by naming itself darwin (the ps options are the same).
 test('darwin birth probe: '+name,{skip,timeout:90000},async t=>{
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{...platform,value:'darwin'});
  t.after(()=>Object.defineProperty(process,'platform',platform));
  const f=await fixture(t);
  if(name==='different ids'){
   const file=agentMetadataPath(f.name,f.meta.launch_id).replace(/\.agent\.json$/,'.resume-native.json');
   const record=JSON.parse(fs.readFileSync(file,'utf8'));
   fs.writeFileSync(file,JSON.stringify({...record,pane_pid:record.pane_pid+1}));
  }
  const spawn=childProcess.spawn,spawnSync=childProcess.spawnSync;let probes=0;
  t.mock.method(childProcess,'spawn',function(binary,args,options){
   if(binary!=='/bin/ps'||args[1]!=='pid=,lstart=')return spawn(binary,args,options);
   probes++;return spawn('/bin/sh',['-c',reply(args)],options);
  });
  t.mock.method(childProcess,'spawnSync',function(binary,args,options){
   assert.notEqual(binary,'/bin/ps','no synchronous ps on the macOS send path');
   return spawnSync(binary,args,options);
  });
  syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const sent=core.sendAgentMessage(f.name,'PROBE-BODY',{raw:true});
  if(reason)await assert.rejects(sent,error=>error.resumeFailure?.reason===reason&&error.resumeFailure.input==='not_sent');
  else await sent;
  if(name!=='different ids')assert.equal(probes,1,'the births are read once per send');
 });
}

// ---- corrected evidence: deterministic site/effect matrix + pinned-bypass trace (temporary file; saved under docs/evidence) ----
const BODY='MATRIX-BODY';
Error.stackTraceLimit=80;
const FMT='#{pane_pid}\t#{pane_dead}';
const drafted=f=>fs.existsSync(f.keys+'-draft')&&fs.readFileSync(f.keys+'-draft','utf8').includes(BODY);
const siteOf=f=>{const st=new Error().stack;
 if(/submitAgentComposerText/.test(st))return drafted(f)?'D_after_paste_before_enter':'C_before_paste';
 if(/waitAgentTuiReady/.test(st))return 'B_ready_wait';
 if(/sendAgentMessageInLock/.test(st))return 'A_before_ready_wait';
 return 'other';};
const armSite=(t,mode,target,f,state)=>{
 const spawn=childProcess.spawnSync;
 t.mock.method(childProcess,'spawnSync',function(binary,args,options){
  if(!state.fired&&Array.isArray(args)){
   const obs=args.includes('display-message')&&args.includes(FMT);
   const enter=target==='E_enter_key'&&drafted(f)&&args.some(a=>typeof a==='string'&&/send-keys[^;]*\bEnter\b/.test(a));
   if((obs&&siteOf(f)===target&&mode!=='none')||enter){
    state.fired=true;
    if(mode==='malformed'&&obs)return {status:0,stdout:'\t\n',stderr:'',signal:null,pid:0,output:[null,'\t\n','']};
    if(mode==='rcfail'&&obs)return {status:1,stdout:'',stderr:'fixture: server busy\n',signal:null,pid:0,output:[null,'','fixture: server busy\n']};
    if(mode==='vanish'||mode==='recreated'){
     // A second session keeps the server answering: tmux then reads the gone target as rc=0 blank fields.
     const run=(...command)=>spawn(binary,[...args.slice(0,args.findIndex(a=>a==='display-message'||a==='if-shell'||a==='send-keys')),...command],options);
     run('new-session','-d','-s','other','sleep','60');run('kill-session','-t',f.name);
     if(mode==='recreated')run('new-session','-d','-s',f.name,'sleep','60');
     return spawn(binary,args,options);
    }
   }
  }
  return spawn(binary,args,options);
 });
 syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
};
const EXPECT={A_before_ready_wait:'not_sent',B_ready_wait:'not_sent',C_before_paste:'not_sent',D_after_paste_before_enter:'unknown',E_enter_key:'unknown'};
const REASON={malformed:'identity_unknown',rcfail:'identity_unknown',vanish:'native_replaced',recreated:'native_replaced'};
const cases=[];
for(const site of ['A_before_ready_wait','B_ready_wait','C_before_paste','D_after_paste_before_enter'])for(const mode of ['malformed','rcfail','vanish','recreated'])cases.push([mode,site]);
cases.push(['vanish','E_enter_key']);
for(const [mode,site] of cases){
 test('matrix '+mode+' @ '+site,{skip,timeout:90000},async t=>{
  const f=await fixture(t);const state={fired:false};armSite(t,mode,site,f,state);
  let out;
  try{await core.sendAgentMessage(f.name,BODY,{raw:true});out={threw:false};}
  catch(error){out={threw:true,cls:error.constructor.name,code:String(error.message).split(':')[0].slice(0,40),input:error.resumeFailure?.input??null,reason:error.resumeFailure?.reason??null,message:error.message};}
  const draft=drafted(f),submitted=fs.existsSync(f.keys)&&fs.readFileSync(f.keys,'utf8').includes(BODY);
  const row={mode,site,fired:state.fired,...out,body_in_composer:draft,body_submitted:submitted,expected_input:EXPECT[site]};
  assert.equal(state.fired,true,'the marker was reached');
  assert.equal(out.threw,true);
  assert.equal(out.cls,'AgentResumeError','typed');
  assert.equal(out.input,EXPECT[site],'input');
  assert.equal(out.reason,REASON[mode],JSON.stringify(row));
  const before=site!=='D_after_paste_before_enter'&&site!=='E_enter_key';
  assert.equal(draft,!before,'effect precondition: body typed '+(before?'not yet':'already'));
  assert.equal(submitted,false,'nothing was submitted');
  const sent=fs.existsSync(f.keys+'-draft')?fs.readFileSync(f.keys+'-draft','utf8').split(BODY).length-1:0;
  assert.ok(sent<=1,'no replay: the body was typed at most once');
 });
}

// The session goes between verifyCreatedNative's listing and its pane read.
test('a session closed after the listing of verifyCreatedNative is native_replaced',{skip,timeout:90000},async t=>{
 const f=await fixture(t),spawn=childProcess.spawnSync;let fired=false;
 t.mock.method(childProcess,'spawnSync',function(binary,args,options){
  const at=Array.isArray(args)?args.indexOf('display-message'):-1;
  if(!fired&&at>=0&&args.some(a=>String(a).startsWith('#{session_id}\t#{session_name}\t#{pid}'))){
   fired=true;const run=(...command)=>spawn(binary,[...args.slice(0,at),...command],options);
   run('new-session','-d','-s','other','sleep','60');run('kill-session','-t',f.name);
  }
  return spawn(binary,args,options);
 });
 syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 await assert.rejects(core.sendAgentMessage(f.name,BODY,{raw:true}),error=>{
  assert.equal(error.resumeFailure?.reason,'native_replaced',error.message);
  return error.resumeFailure.input==='not_sent';
 });
 assert.equal(fired,true,'the pane read was reached');
});

// No receipt (no .resume-native.json, not resumed): the send runs without a native frame. The send-level record still decides input.
for(const mode of ['malformed','rcfail','vanish'])for(const site of ['A_before_ready_wait','B_ready_wait','C_before_paste','D_after_paste_before_enter']){
 test('no receipt: '+mode+' @ '+site,{skip,timeout:90000},async t=>{
  const f=await fixture(t);
  fs.rmSync(agentMetadataPath(f.name,f.meta.launch_id).replace(/\.agent\.json$/,'.resume-native.json'),{force:true});
  const state={fired:false};armSite(t,mode,site,f,state);
  let out;
  try{await core.sendAgentMessage(f.name,BODY,{raw:true});out={threw:false};}
  catch(error){out={threw:true,cls:error.constructor.name,input:error.resumeFailure?.input??null,reason:error.resumeFailure?.reason??null,message:error.message};}
  const draft=drafted(f),submitted=fs.existsSync(f.keys)&&fs.readFileSync(f.keys,'utf8').includes(BODY);
  assert.equal(state.fired,true,'the marker was reached');
  assert.equal(out.threw,true);
  assert.equal(out.cls,'AgentResumeError','typed');
  assert.equal(out.input,EXPECT[site],'input');
  assert.equal(out.reason,REASON[mode],JSON.stringify(out));
  assert.equal(draft,site==='D_after_paste_before_enter','effect precondition');
  assert.equal(submitted,false,'nothing was submitted');
  const sent=fs.existsSync(f.keys+'-draft')?fs.readFileSync(f.keys+'-draft','utf8').split(BODY).length-1:0;
  assert.ok(sent<=1,'no replay: the body was typed at most once');
 });
}
test('pinned: a refusal after a standalone key or a frames own send is unknown once the text reached the pane',{skip,timeout:60000},async t=>{
 const f=await fixture(t),file=agentMetadataPath(f.name,f.meta.launch_id).replace(/\.agent\.json$/,'.resume-native.json');
 const native=JSON.parse(fs.readFileSync(file,'utf8'));
 const receipt={session_id:native.session_id,native_id:native.native_id,server_pid:native.server_pid,pane_id:native.pane_id,pane_pid:native.pane_pid};
 const {withNativeSessionTarget,tmuxCommand}=await import('../dist/tmux-runtime.js');
 const {NativeIdentityError}=await import('../dist/errors.js');
 for(let failOn=2;failOn<=7;failOn++){
  // One marker per round: text left in the composer, or a late write of an earlier round, never counts for this one.
  const marker='k'+failOn+'k';
  let calls=0,error=null;
  try{withNativeSessionTarget(receipt,()=>{if(++calls>=failOn)throw new NativeIdentityError('AGENT_RESUME_UNCONFIRMED: fixture','identity_unknown');},()=>{
   tmuxCommand(false,'send-keys','-t',f.name,'-l',marker);core.sendKeyResult(f.name,'Enter');
  });}catch(e){error=e;}
  if(failOn===7){assert.equal(error,null,'verify is not reached again');continue;}
  assert.ok(error,'the refusal is raised');
  const input=error.resumeFailure?error.resumeFailure.input:(error.inputIssued?'unknown':'not_sent');
  // The fixture writes after it reads the key, later than send-keys returns. Enter moves the draft into the submitted lines.
  const reached=()=>[f.keys+'-draft',f.keys].some(path=>fs.existsSync(path)&&fs.readFileSync(path,'utf8').includes(marker));
  for(const until=Date.now()+(input==='unknown'?5000:500);!reached()&&Date.now()<until;)await sleep(20);
  assert.equal(input,reached()?'unknown':'not_sent','failOn '+failOn+': input follows the effect');
 }
});
