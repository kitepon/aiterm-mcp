import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {agentEventPath,writeAgentMetadata} from '../dist/agent-shared.js';
import {agentAcpMachineFilePath} from '../dist/acp-machine-stream.js';

const uuid='11111111-2222-4333-8444-555555555555';

test('ACP machine seats read idle/running seat turns from acp-machine-state and acp-stream; mismatch fails closed',async t=>{
 const tmux=path.join(process.env.HOME,'tmux-fixture');fs.writeFileSync(tmux,'',{mode:0o700});process.env.AITERM_TMUX=tmux;process.env.AITERM_PSMUX=tmux;
 const born='Sat Nov 7 06:00:00 2026',metas={};let active='',clock=1800000000000;
 const NativeDate=Date;global.Date=class extends NativeDate{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock;}};
 t.after(()=>{global.Date=NativeDate;});
 const mk=(name,kind,launch,extra={})=>{
  const meta={kind,aiterm_session:name,launch_id:launch,event_file:agentEventPath(name,launch),created_at:new Date().toISOString(),cwd:process.env.HOME,
   vendor_session_id:uuid,initial_prompt:'none',node_platform:process.platform,agent_executable:'native-'+kind,
   agent_role:'subagent',parent_session_id:'fixture_parent',delegation_depth:1,lineage:'host-root>codex:fixture_parent',delegation_allowed:true,
   hook_route:'shared_'+kind+'_home',[kind+'_home']:path.join(process.env.HOME,name),[kind+'_harness']:kind+'-machine',...extra};
  if(kind==='cursor')meta.completion_route='cursor_transcript';
  writeAgentMetadata(meta);metas[name]=meta;return meta;
 };
 const state=(meta,s,session_id=uuid)=>fs.writeFileSync(agentAcpMachineFilePath(meta.aiterm_session,meta.launch_id,'state'),JSON.stringify({schema:'aiterm.acp-machine-state.v1',state:s,...session_id?{session_id}:{}}));
 const done=(meta,n)=>fs.appendFileSync(agentAcpMachineFilePath(meta.aiterm_session,meta.launch_id,'stream'),JSON.stringify({aiterm:'prompt_completed',at:new Date(clock).toISOString(),prompt_id:'p'+n,session_id:uuid,stop_reason:'end_turn'})+'\n');
 const result=stdout=>({status:0,signal:null,stdout,stderr:'',pid:0,output:[null,stdout,'']});
 const oldSpawn=childProcess.spawnSync,oldKill=process.kill;
 childProcess.spawnSync=(bin,args)=>{
  if(bin==='where.exe')return result('C:\\Program Files\\PowerShell\\7\\pwsh.exe\n');
  if(bin.toLowerCase().endsWith('pwsh.exe')){
   if(args.at(-1).includes('$PSVersionTable'))return result('{"edition":"Core","major":7}');
   const script=Buffer.from(args.at(-1),'base64').toString('utf16le'),si=new NativeDate(born).toISOString();
   if(script.includes('Get-CimInstance Win32_Process |'))return result(JSON.stringify([{pid:222,parent_pid:1,started_identity:si,command:'bash',cpu_seconds:0},
    {pid:333,parent_pid:222,started_identity:si,command:'native-'+metas[active].kind+' '+metas[active].launch_id,cpu_seconds:0}]));
   if(script.includes('StartTime.ToUniversalTime'))return result(JSON.stringify([process.pid,222,333].map(pid=>({pid,started_identity:si}))));
   throw Error('Unexpected mocked PowerShell read');
  }
  if(bin===tmux){
   if(args.includes('-V'))return result(process.platform==='win32'?'psmux 3.3.9\n':'tmux 3.5\n');
   if(args.includes('list-sessions'))return result(Object.values(metas).map((m,i)=>args.at(-1).includes('#{pane_current_command}')?m.aiterm_session+'\t'+m.kind+'\t0\t80\t24':'$'+i+'\t'+m.aiterm_session).join('\n')+'\n');
   active=Object.keys(metas).find(k=>k===args[args.indexOf('-t')+1])??active;
   if(args.includes('display-message'))return result('222\t0\n');
   if(args.includes('capture-pane'))return result('');
  }
  if(args.includes('pid=,stat=,lstart='))return result('222 S '+born+'\n333 S '+born+'\n');
  if(args.includes('pid=,lstart=')){const ids=args.at(-1).split(',').map(Number);return result(ids.filter(id=>id!==2147483000).map(id=>id+' '+born).join('\n')+'\n');}
  if(args.includes('pid=,ppid=,pgid=,stat=,lstart=,time=,command='))return result('222 1 222 S '+born+' 00:00:00 bash\n333 222 333 S '+born+' 00:00:00 native-'+metas[active].kind+' '+metas[active].launch_id+'\n');
  throw Error('Unexpected subprocess: '+JSON.stringify([bin,args]));
 };
 process.kill=(pid,signal)=>{if(pid===2147483000&&signal===0)throw Object.assign(Error('gone'),{code:'ESRCH'});if((pid===222||pid===333)&&signal===0)return true;return oldKill(pid,signal);};
 // The mocked pids have no /proc of their own: Linux then asks ps for the two.
 const oldRead=fs.readFileSync;
 fs.readFileSync=(file,...rest)=>{if(/^\/proc\/(222|333)\/stat$/.test(String(file)))throw Object.assign(Error('denied'),{code:'EACCES'});return oldRead(file,...rest);};
 syncBuiltinESMExports();t.after(()=>{childProcess.spawnSync=oldSpawn;process.kill=oldKill;fs.readFileSync=oldRead;syncBuiltinESMExports();});
 const core=await import('../dist/core.js');
 const turn=meta=>{active=meta.aiterm_session;return core.readSeatTurns([meta.aiterm_session]).seats[0]?.turn;};
 const settle=meta=>{assert.equal(turn(meta),null,'first ready only starts the settle clock');clock+=300;return turn(meta);};

 const ag=mk('acp_ag','antigravity','abcd'.repeat(8));
 state(ag,'idle');
 assert.deepEqual(settle(ag),{state:'idle'},'idle antigravity-machine, no .antigravity-session.json');
 state(ag,'busy');assert.equal(turn(ag)?.state,'running');
 done(ag,1);state(ag,'idle');assert.deepEqual(settle(ag),{state:'idle'},'busy -> idle after prompt_completed');
 state(ag,'busy');const second=turn(ag);assert.equal(second?.state,'running');
 done(ag,2);state(ag,'idle');assert.deepEqual(settle(ag),{state:'idle'});

 const cu=mk('acp_cu','cursor','bcde'.repeat(8));
 state(cu,'idle');assert.deepEqual(settle(cu),{state:'idle'},'idle cursor-machine, no cursor transcript');

 const bad=mk('acp_bad','antigravity','cdef'.repeat(8));
 state(bad,'idle','99999999-2222-4333-8444-555555555555');assert.equal(turn(bad),null,'vendor_session_id mismatch');clock+=300;assert.equal(turn(bad),null);
 state(bad,'idle',null);assert.equal(turn(bad),null,'missing session_id');clock+=300;assert.equal(turn(bad),null);
});
