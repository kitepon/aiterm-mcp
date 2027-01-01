import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// One own_work read asks tmux for the panes once, however many seats it has (psmux keeps the per-session read).
test('seatOwnWork reads the panes of all seats with one tmux process', {skip:process.platform==='win32'}, async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'own-work-panes-'));
  const bin=path.join(root,'tmux'),calls=path.join(root,'calls'),names=['own-a','own-b','own-c'];
  const panes=names.map(name=>[name,'1','1',process.pid,'0'].join('\t')).join('\n');
  fs.writeFileSync(bin,`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');
if(args.includes('-V'))console.log('tmux 3.6');
else if(args.includes('list-panes'))console.log(${JSON.stringify(panes)});
`,{mode:0o755});
  Object.assign(process.env,{HOME:root,TMPDIR:root,XDG_RUNTIME_DIR:root,AITERM_TMUX:bin});
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const core=await import('../dist/core.js');
  const {createCodexAgentMetadata}=await import('../dist/harnesses/codex.js');
  const {writeAgentMetadata}=await import('../dist/agent-shared.js');
  const {readRuntimeProcesses}=await import('../dist/process-runtime.js');
  const command=readRuntimeProcesses().find(row=>row.pid===process.pid).command;
  const executable=command.split(/\s+/).find(token=>token.includes('own-work-one-pane-read.test.mjs'));
  assert.ok(executable);
  for(const name of names){
    const meta=createCodexAgentMetadata(name,root,'none',{},undefined,{agentRole:'subagent',parentSessionId:'host-root',delegationDepth:1,lineage:'host-root>codex:'+name,delegationAllowed:true});
    meta.agent_executable=executable;writeAgentMetadata(meta);
  }
  fs.writeFileSync(calls,'');
  const work=await core.seatOwnWork(names,null);
  for(const name of names)assert.equal(typeof work.get(name)?.processes,'number',name);
  const reads=fs.readFileSync(calls,'utf8').trim().split('\n').map(x=>JSON.parse(x)).filter(args=>!args.includes('-V'));
  assert.equal(reads.length,1,JSON.stringify(reads));
  assert.ok(reads[0].includes('list-panes')&&reads[0].includes('-a'));
});
