import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {observeManagedSpan,closeManagedSpan,withManagedSpan,managedSpanDirectory,SPAN_HELD} from '../dist/managed-seat-turn.js';
import {agentEventPath,writeAgentMetadata} from '../dist/agent-shared.js';
import {agentManagedClaudeSettingsPath,agentClaudeResultPath} from '../dist/harnesses/claude.js';
import {cursorTranscriptForSession} from '../dist/harnesses/cursor.js';
import {grokEventsTranscript} from '../dist/harnesses/grok.js';
import {antigravityBindingFile} from '../dist/harnesses/antigravity.js';

const rule='────────────────', uuid='11111111-2222-4333-8444-555555555555';
const frames={
 claude:{busy:['Claude Code','✻ Musing… (esc to interrupt)',rule,'❯ ',rule,'  bypass permissions'].join('\n'),
  ready:['Claude Code','✻ Cogitated for 11s · done 4:45 AM',rule,'❯ ',rule,'  bypass permissions'].join('\n')},
 grok:{busy:'Waiting for response… 12s [stop]\n│ >                      │\n╰──────── Grok 4.6 (medium) · always-approve ─╯',
  ready:'╭────────────────────────╮\n│ >                      │\n╰──────── Grok 4.6 (medium) · always-approve ─╯'},
 cursor:{busy:'Cursor Agent\n⠋ Working\n→ \nctrl+c to stop\n',ready:'Cursor Agent\n→ Add a follow-up\n'},
 antigravity:{busy:'⣯ Working...\n>\nesc to cancel',ready:'finished\n>\n? for shortcuts'}
};

test('real metadata producer projects four original rows from mocked live native reads; no CLI or pane is launched',
 async t=>{
 const tmux=path.join(process.env.HOME,'tmux-fixture');fs.writeFileSync(tmux,'',{mode:0o700});process.env.AITERM_TMUX=tmux;process.env.AITERM_PSMUX=tmux;
 const metas={},screens={},terminals={},dead=new Set();let activeKind='claude',born='Sat Nov 7 06:00:00 2026',replaced=false,replaceAtCapture=false,atCapture=null,stopped=false,clock=1800000000000,elapsed=0,readCost=0;
 const performanceDescriptor=Object.getOwnPropertyDescriptor(global,'performance');
 Object.defineProperty(global,'performance',{configurable:true,value:{now:()=>elapsed}});
 t.after(()=>Object.defineProperty(global,'performance',performanceDescriptor));
 const NativeDate=Date;global.Date=class extends NativeDate{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}};
 t.after(()=>{global.Date=NativeDate;});
 for(const kind of Object.keys(frames)){
  const name='span_'+kind,launch='abcd'.repeat(8),home=path.join(process.env.HOME,kind);
  const meta={kind,aiterm_session:name,launch_id:launch,event_file:agentEventPath(name,launch),created_at:new Date().toISOString(),cwd:process.env.HOME,
   vendor_session_id:uuid,initial_prompt:'none',node_platform:process.platform,agent_executable:'native-'+kind,
   agent_role:'subagent',parent_session_id:'fixture_parent',delegation_depth:1,lineage:'host-root>codex:fixture_parent',delegation_allowed:true,
   hook_route:'shared_'+kind+'_home',[kind+'_home']:home};
  if(kind==='claude')Object.assign(meta,{hook_route:'shared_claude_settings',claude_settings:agentManagedClaudeSettingsPath(name,launch),result_file:agentClaudeResultPath(name,launch)});
  if(kind==='cursor'||kind==='grok')meta.completion_route=kind+'_transcript';
  if(kind==='grok'){fs.mkdirSync(home,{recursive:true});meta.grok_auth_path=path.join(home,'auth.json');fs.writeFileSync(meta.grok_auth_path,'{}');}
  writeAgentMetadata(meta);metas[kind]=meta;screens[kind]=frames[kind].busy;
  if(kind==='cursor'){
   const transcript=cursorTranscriptForSession(meta,uuid);fs.mkdirSync(path.dirname(transcript),{recursive:true});fs.writeFileSync(transcript,JSON.stringify({role:'user',content:'actual root input'})+'\n');
   terminals[kind]=()=>fs.appendFileSync(transcript,JSON.stringify({type:'turn_ended',status:'success'})+'\n');
  }else if(kind==='grok'){
   const transcript=grokEventsTranscript(meta);fs.mkdirSync(path.dirname(transcript),{recursive:true});fs.writeFileSync(transcript,JSON.stringify({type:'turn_started',ts:'native-start'})+'\n');
   terminals[kind]=()=>fs.appendFileSync(transcript,JSON.stringify({type:'turn_ended',outcome:'completed',ts:'native-end'})+'\n');
  }else{
   if(kind==='antigravity'){
    const transcript=path.join(home,'brain',uuid,'.system_generated','transcript.json');fs.mkdirSync(path.dirname(transcript),{recursive:true});fs.writeFileSync(transcript,'[]');
    fs.writeFileSync(antigravityBindingFile(meta),JSON.stringify({conversation_id:uuid,transcript}));
   }
   terminals[kind]=()=>fs.appendFileSync(meta.event_file,JSON.stringify({type:'agent_done',vendor:kind,aiterm_session:name,launch_id:launch,vendor_session_id:uuid,
    turn_id:kind==='claude'?null:'1-0',operation_id:null,reason:'native root terminal',done_status:'turn_done',result_digest:'a'.repeat(64),result_bytes:0,at:new Date().toISOString()})+'\n');
  }
 }
 const oldSpawn=childProcess.spawnSync,oldKill=process.kill,calls=[];
 // One table lists every seat's pane and harness, each with its own pids.
 const kinds=Object.keys(frames),panePid=kind=>222+1000*kinds.indexOf(kind),harnessPid=kind=>panePid(kind)+111;
 const harnessKind=id=>kinds.find(kind=>harnessPid(kind)===id),mocked=id=>kinds.some(kind=>panePid(kind)===id||harnessPid(kind)===id);
 const alive=id=>!dead.has(harnessKind(id)),changed=id=>replaced&&harnessKind(id)===activeKind;
 const result=stdout=>({status:0,signal:null,stdout,stderr:'',pid:0,output:[null,stdout,'']});
 childProcess.spawnSync=(bin,args)=>{
  calls.push([bin,args]);
  if(bin==='where.exe')return result('C:\\Program Files\\PowerShell\\7\\pwsh.exe\n');
  if(bin.toLowerCase().endsWith('pwsh.exe')){
   if(args.at(-1).includes('$PSVersionTable'))return result('{"edition":"Core","major":7}');
   const script=Buffer.from(args.at(-1),'base64').toString('utf16le');
   const started_identity=new NativeDate(born).toISOString();
   if(script.includes('Get-CimInstance Win32_Process |'))return result(JSON.stringify(kinds.flatMap(kind=>[
    {pid:panePid(kind),parent_pid:1,started_identity,command:'bash',cpu_seconds:0},
    ...dead.has(kind)?[]:[{pid:harnessPid(kind),parent_pid:panePid(kind),started_identity:changed(harnessPid(kind))?'2026-11-07T06:00:01.000Z':started_identity,
     command:`native-${kind} ${metas[kind].launch_id}`,cpu_seconds:0}]
   ])));
   if(script.includes('StartTime.ToUniversalTime'))return result(JSON.stringify(/foreach \(\$id in @\(([\d,]+)\)\)/.exec(script)[1].split(',').map(Number)
    .filter(alive).map(id=>({pid:id,started_identity:changed(id)?'2026-11-07T06:00:01.000Z':started_identity}))));
   throw Error('Unexpected mocked PowerShell read');
  }
  if(bin===tmux){
   if(args.includes('-V'))return result(process.platform==='win32'?'psmux 3.3.9\n':'tmux 3.5\n');
   if(args.includes('list-sessions'))return result(Object.values(metas).map((m,i)=>args.at(-1).includes('#{pane_current_command}')
    ?`${m.aiterm_session}\t${m.kind}\t0\t80\t24`:`$${i}\t${m.aiterm_session}`).join('\n')+'\n');
   const target=args[args.indexOf('-t')+1]?.replace(/^=|:$/g,'');activeKind=Object.keys(metas).find(k=>metas[k].aiterm_session===target)??activeKind;
   if(args.includes('display-message'))return result(`${panePid(activeKind)}\t0\n`);
   if(args.includes('capture-pane')){assert.equal(args.slice(args.indexOf('capture-pane')).includes('-S'),false,'No scrollback');if(replaceAtCapture)replaced=true;atCapture?.();atCapture=null;elapsed+=readCost;return result(screens[activeKind]);}
  }
  if(args.includes('pid=,stat=,lstart='))return result(args.at(-1).split(',').map(Number).filter(alive)
   .map(id=>`${id} ${stopped&&harnessKind(id)===activeKind?'T':'S'} ${changed(id)?'Sat Nov 7 06:00:01 2026':born}`).join('\n')+'\n');
  if(args.includes('pid=,lstart=')){
   const ids=args.at(-1).split(',').map(Number);return result(ids.filter(id=>id!==2147483000).map(id=>`${id} ${born}`).join('\n')+'\n');
  }
  if(args.includes('pid=,ppid=,pgid=,stat=,lstart=,time=,command='))return result(kinds.map(kind=>
   `${panePid(kind)} 1 ${panePid(kind)} S ${born} 00:00:00 bash\n`+(dead.has(kind)?'':`${harnessPid(kind)} ${panePid(kind)} ${harnessPid(kind)} S ${changed(harnessPid(kind))?'Sat Nov 7 06:00:01 2026':born} 00:00:00 native-${kind} ${metas[kind].launch_id}\n`)).join(''));
  throw Error('Unexpected subprocess: '+JSON.stringify([bin,args]));
 };
 process.kill=(pid,signal)=>{if(pid===2147483000&&signal===0)throw Object.assign(Error('gone'),{code:'ESRCH'});if(mocked(pid)&&signal===0)return true;return oldKill(pid,signal);};
 // The mocked pids have no /proc of their own: Linux then asks ps for the two.
 const oldRead=fs.readFileSync;
 fs.readFileSync=(file,...rest)=>{if(mocked(Number(/^\/proc\/(\d+)\/stat$/.exec(String(file))?.[1])))throw Object.assign(Error('denied'),{code:'EACCES'});return oldRead(file,...rest);};
 syncBuiltinESMExports();t.after(()=>{childProcess.spawnSync=oldSpawn;process.kill=oldKill;fs.readFileSync=oldRead;syncBuiltinESMExports();});
 const core=await import('../dist/core.js');
 const row=kind=>core.readSeatTurns([metas[kind].aiterm_session]).seats[0];
 activeKind='claude';screens.claude=['Claude Code',rule,'❯ ',rule,'  bypass permissions'].join('\n');
 assert.equal(row('claude').turn,null,'Fresh no-prompt Claude: first ready is not idle');clock+=300;
 assert.deepEqual(row('claude').turn,{state:'idle'},'Fresh never-busy Claude with no span/terminal settles idle without a completion line');
 screens.claude=frames.claude.busy;
 for(const kind of Object.keys(frames)){
  activeKind=kind;const first=row(kind);assert.equal(first.harness,{claude:'claude-code',grok:'grok-cli',cursor:'cursor-cli',antigravity:'antigravity-cli'}[kind]);
  assert.equal(first.turn?.state,'running',kind+' '+JSON.stringify(calls.at(-1)));
  assert.equal(first.turn.started_at,new Date().toISOString());
  const stateFile=path.join(managedSpanDirectory(metas[kind]),'span.json'),unchanged=fs.readFileSync(stateFile,'utf8');
  clock+=720000;assert.deepEqual(row(kind).turn,first.turn);assert.equal(fs.readFileSync(stateFile,'utf8'),unchanged);
  screens[kind]='No distinguishable parent occupancy';assert.equal(row(kind).turn,null,'Quiet ambiguous wait stays unavailable');
  screens[kind]=frames[kind].busy;assert.deepEqual(row(kind).turn,first.turn,'Fresh positive occupancy restores same captured span');
  if(kind==='claude'){
   fs.appendFileSync(metas[kind].event_file,JSON.stringify({type:'agent_done',vendor:kind,aiterm_session:metas[kind].aiterm_session,launch_id:metas[kind].launch_id,
    vendor_session_id:uuid,turn_id:null,operation_id:null,done_status:'turn_done',result_digest:'b'.repeat(64),result_bytes:0})+'\n');
   screens[kind]=frames[kind].ready;assert.equal(row(kind).turn,null);clock+=300;assert.equal(row(kind).turn,null,'No native event timestamp cannot become read-time terminal');
   screens[kind]=frames[kind].busy;assert.deepEqual(row(kind).turn,first.turn);
  }
  terminals[kind]();assert.deepEqual(row(kind).turn,first.turn,'Current busy wins over late terminal');
  if(kind==='claude'){
   screens[kind]=frames[kind].ready.replace('✻ Cogitated for 11s · done 4:45 AM','● prior result');
   assert.equal(row(kind).turn,null);clock+=300;assert.equal(row(kind).turn,null,'Late Stop plus a plain composer cannot settle a quiet wait');
   screens[kind]=frames[kind].busy;assert.deepEqual(row(kind).turn,first.turn);
  }
  screens[kind]=frames[kind].ready;assert.equal(row(kind).turn,null,'First ready is unavailable');clock+=300;
  assert.deepEqual(row(kind).turn,{state:'idle'},kind+' actual root terminal + settled ready');
  screens[kind]=frames[kind].busy;assert.notEqual(row(kind).turn.turn_id,first.turn.turn_id);
  dead.add(kind);assert.equal(row(kind).turn,null);dead.delete(kind);
 }
 activeKind='claude';replaceAtCapture=true;assert.equal(row('claude').turn,null,'Native birth changing during read is unavailable');
 replaceAtCapture=false;replaced=false;
 readCost=15000;assert.equal(row('claude').turn,null,'A read outside observation freshness is unavailable');
 readCost=6000;
 const batch=core.readSeatTurns(Object.values(metas).map(meta=>meta.aiterm_session));
 assert.equal(batch.seats[0].turn,null,'An early row cannot be restamped fresh after later slow reads');
 assert.equal(batch.seats.at(-1).turn.state,'running');readCost=0;
 // One process table serves every seat of a read, and this server's own start is not read again.
 const names=Object.values(metas).map(meta=>meta.aiterm_session);
 const tables=()=>calls.filter(([,args])=>process.platform==='win32'?args.includes('-EncodedCommand')&&Buffer.from(args.at(-1),'base64').toString('utf16le').includes('Get-CimInstance Win32_Process |')
  :args.includes('pid=,ppid=,pgid=,stat=,lstart=,time=,command=')).length;
 calls.length=0;
 assert.deepEqual(core.readSeatTurns(names).seats.map(seat=>seat.turn?.state),names.map(()=>'running'));
 assert.equal(tables(),1);assert.equal(calls.filter(([,args])=>args.includes('pid=,lstart=')).length,0);
 // A harness that ends or stops during the read answers null.
 activeKind='claude';atCapture=()=>dead.add('claude');assert.equal(row('claude').turn,null,'Ended during the read');dead.clear();
 if(process.platform!=='win32'){atCapture=()=>{stopped=true;};assert.equal(row('claude').turn,null,'Stopped during the read');stopped=false;}
 assert.equal(row('claude').turn.state,'running');
 const meta=metas.claude;
 const lockDir=path.join(managedSpanDirectory(meta),'lock');
 withManagedSpan(meta,()=>assert.equal(withManagedSpan(meta,()=>{throw Error('Concurrent writer');}),SPAN_HELD));
 withManagedSpan(meta,()=>assert.deepEqual(core.readSeatTurns([meta.aiterm_session]),{schema:'aiterm.seat-turns.v1',seats:[],unread:[meta.aiterm_session]},'A seat another live reader holds is unread, not an unknown turn'));
 fs.mkdirSync(lockDir);fs.writeFileSync(path.join(lockDir,'owner.json'),JSON.stringify({pid:2147483000,started_identity:born,token:'dead'}));
 assert.equal(withManagedSpan(meta,()=>42),42,'Dead observer lock recovers by retained inode quarantine');
 assert.ok(fs.readdirSync(managedSpanDirectory(meta)).some(name=>name.startsWith('retired-')));
 assert.ok(calls.every(([bin])=>bin===tmux||bin==='/bin/ps'||bin==='where.exe'||bin.toLowerCase().endsWith('pwsh.exe')));
});

test('closeManagedSpan ends a running span on a recorded end without a Stop; the next busy frame opens a new span',()=>{
 const file=path.join(process.env.HOME,'close-span.json'),binding='["close"]';
 const running=observeManagedSpan(file,binding,'busy','stop-1',new Date().toISOString());
 assert.equal(running.state,'running');
 assert.deepEqual(closeManagedSpan(file,binding,'limit:2026-11-11T12:51:56.309Z',()=>'pos'),{state:'idle'});
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).span,null);
 const next=observeManagedSpan(file,binding,'busy','stop-1',new Date().toISOString());
 assert.equal(next.state,'running');assert.notEqual(next.turn_id,running.turn_id);assert.equal(next.interim_from,'pos');
});
