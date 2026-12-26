import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {claudeProjectSlug} from '../dist/harnesses/claude.js';
import {agentEventPath,writeAgentMetadata,agentMetadataPath,agentsDir} from '../dist/agent-shared.js';
import {agentManagedClaudeSettingsPath,agentClaudeResultPath} from '../dist/harnesses/claude.js';
import {writeAgentLifecycle} from '../dist/agent-lifecycle.js';
import {SOCK} from '../dist/tmux-runtime.js';
import {retireSavedAgentSessions,savedSessionRetirees,listSessionsResult} from '../dist/core.js';

const DAY=86_400_000,now=Date.parse('2026-12-12T00:00:00Z');
const iso=ms=>new Date(ms).toISOString();
let n=0;
// A saved seat: created and hibernated `idleDays` ago.
function seat(name,{cwd,idleDays,state='hibernated',fork=false}){
 const launch=(++n).toString(16).padStart(32,'0'),at=iso(now-idleDays*DAY);
 const meta={kind:'claude',aiterm_session:name,launch_id:launch,event_file:agentEventPath(name,launch),created_at:at,cwd,
  vendor_session_id:'11111111-2222-4333-8444-'+String(n).padStart(12,'0'),initial_prompt:'none',node_platform:process.platform,agent_executable:'claude',
  agent_role:'subagent',parent_session_id:'host-root',delegation_depth:1,lineage:'host-root>x',delegation_allowed:true,
  hook_route:'shared_claude_settings',claude_home:process.env.HOME,claude_settings:agentManagedClaudeSettingsPath(name,launch),result_file:agentClaudeResultPath(name,launch),
  ...(fork?{fork_of:{session_id:'m',vendor_session_id:'11111111-2222-4333-8444-000000000000',write_ban:{path:cwd,method:'landlock'},first_input:'x'}}:{})};
 writeAgentMetadata(meta);
 if(state)writeAgentLifecycle(meta,{schema:'aiterm.agent-lifecycle.v1',launch_id:launch,state,socket:SOCK,at,anchor:at,native_id:'$1',recipe_digest:'a'.repeat(64),
  pane:{pid:1,process_group_id:null,started_identity:'fixture',argv_digest:'b'.repeat(64)}});
 return meta;
}
const files=name=>fs.readdirSync(agentsDir()).filter(f=>f.startsWith(name+'.'));

test('saved-session retention: a superseded or expired dormant name is retired, everything else stays',async()=>{
 const old=seat('ret_old_a',{cwd:'/ret/a',idleDays:40});              // past 30 days, no successor
 const transcript=path.join(process.env.HOME,'projects',claudeProjectSlug(old.cwd),old.vendor_session_id+'.jsonl');
 fs.mkdirSync(path.dirname(transcript),{recursive:true});fs.writeFileSync(transcript,'{}\n');
 seat('ret_sup_b',{cwd:'/ret/b',idleDays:5});                         // replaced by ret_new_b
 seat('ret_new_b',{cwd:'/ret/b',idleDays:2});
 seat('ret_keep_c',{cwd:'/ret/c',idleDays:5});                        // nothing replaced it, under 30 days
 seat('ret_fresh_d',{cwd:'/ret/d',idleDays:1});                       // replaced but inside the 3-day grace
 seat('ret_new_d',{cwd:'/ret/d',idleDays:0.5});
 seat('ret_main_e',{cwd:'/ret/e',idleDays:5});                        // a fork does not replace its main
 seat('ret_fork_e',{cwd:'/ret/e',idleDays:0.2,fork:true,state:null});
 seat('ret_live_f',{cwd:'/ret/f',idleDays:40});                       // native session present
 seat('ret_stop_g',{cwd:'/ret/g',idleDays:40,state:'stopping'});      // not dormant: evidence of an unfinished stop
 seat('ret_van_h',{cwd:'/ret/h',idleDays:6,state:null});              // vanished, replaced
 seat('ret_new_h',{cwd:'/ret/h',idleDays:0.1,state:null});
 const live=new Set(['ret_live_f','ret_new_h']);
 assert.deepEqual(savedSessionRetirees(live,now).map(r=>r.name).sort(),['ret_old_a','ret_sup_b','ret_van_h']);
 const before=listSessionsResult([],undefined,{vanished:true}).sessions.length;
 assert.deepEqual((await retireSavedAgentSessions(live,{now})).sort(),['ret_old_a','ret_sup_b','ret_van_h']);
 for(const gone of ['ret_old_a','ret_sup_b','ret_van_h'])assert.equal(files(gone).filter(f=>f.endsWith('.agent.json')).length,0,gone);
 for(const kept of ['ret_new_b','ret_keep_c','ret_fresh_d','ret_main_e','ret_fork_e','ret_live_f','ret_stop_g','ret_new_h'])assert.ok(files(kept).some(f=>f.endsWith('.agent.json')),kept);
 assert.ok(files('ret_old_a').some(f=>f==='ret_old_a.fork-source.json'),'fork-source stays (ADR 0140)');
 assert.ok(listSessionsResult([],undefined,{vanished:true}).sessions.length<before,'pty_list rows shrink');
 assert.deepEqual(await retireSavedAgentSessions(live,{now}),[],'idempotent');
});

test('saved-session retention: one sweep retires at most the limit, oldest first',async()=>{
 for(let i=0;i<5;i++)seat('lim_'+i,{cwd:'/lim/'+i,idleDays:40+i});
 assert.deepEqual(await retireSavedAgentSessions(new Set(['ret_live_f']),{now,limit:2}),['lim_4','lim_3']);
 assert.deepEqual((await retireSavedAgentSessions(new Set(['ret_live_f']),{now})).sort(),['lim_0','lim_1','lim_2']);
});
