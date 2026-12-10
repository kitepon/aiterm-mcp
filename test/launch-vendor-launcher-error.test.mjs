import './seat-env.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {vendorLauncherDetail,vendorLauncherMeta} from '../dist/terminal-launch-error.js';
import {ProcessProbeError} from '../dist/process-runtime.js';
import {AitermError} from '../dist/errors.js';

const hasTmux=process.platform!=='win32'&&spawnSync('tmux',['-V']).status===0;

test('the vendor launcher detail is closed words: probe and system code of a ProcessProbeError, leading code of an AitermError, nothing else',()=>{
  const probe=new ProcessProbeError('SECRET /home/x argv',{code:'ETIMEDOUT',status:null,signal:'SIGTERM',probe:'table'});
  assert.deepEqual(vendorLauncherDetail('claude-machine','pane_send',probe),
    {harness:'claude-machine',launch_stage:'pane_send',error_name:'Error',cause_code:'2',probe:'table',probe_code:'ETIMEDOUT'});
  assert.deepEqual(vendorLauncherDetail('claude-code','launch_argv',new AitermError('PTY_START_FAILED: SECRET detail',2)),
    {harness:'claude-code',launch_stage:'launch_argv',error_name:'Error',cause_code:'2',leading_code:'PTY_START_FAILED'});
  const odd=vendorLauncherDetail('claude-code','metadata_prepare',Object.assign(new Error('x'),{name:'bad name/with space',code:'/secret/path'}));
  assert.deepEqual(odd,{harness:'claude-code',launch_stage:'metadata_prepare',error_name:'Error',cause_code:'none'});
  assert.equal(vendorLauncherMeta(odd,false)['aiterm/launch_error'].code,'AGENT_LAUNCH_UNCONFIRMED');
  assert.equal(vendorLauncherMeta(odd,true)['aiterm/launch_error'].code,'AGENT_LAUNCH_NOT_STARTED');
  assert.ok(!JSON.stringify(probe.processFailure).includes('SECRET'));
});

test('agent_launch answers a pane_send failure with _meta aiterm/launch_error naming the stage and cause',{skip:!hasTmux,timeout:120_000},async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'launch-stage-'));
  const real=spawnSync('sh',['-c','command -v tmux'],{encoding:'utf8'}).stdout.trim();
  // The launch line is typed into the pane through tmux; this tmux refuses exactly that, so send() throws at the pane_send stage.
  const tmux=path.join(dir,'tmux');
  fs.writeFileSync(tmux,`#!/bin/sh\ncase "$*" in *load-buffer*|*paste-buffer*|*send-keys*) echo "refused SECRET_PROMPT" >&2; exit 1;; esac\nexec ${real} "$@"\n`,{mode:0o755});
  const bin=path.join(dir,'claude');
  fs.writeFileSync(bin,`#!${process.execPath}\nprocess.exit(99);\n`,{mode:0o755});
  const client=new Client({name:'launch-stage',version:'1'});
  const transport=new StdioClientTransport({command:process.execPath,args:[path.resolve('dist/index.js')],env:{...process.env,CLAUDE_BIN:bin,AITERM_TMUX:tmux},stderr:'pipe'});
  try {
    await client.connect(transport);
    const result=await client.callTool({name:'agent_launch',arguments:{harness:'claude-code',session_name:'launch_stage',cwd:dir,prompt:'SECRET_PROMPT'}});
    assert.equal(result.isError,true,JSON.stringify(result));
    const meta=result._meta['aiterm/launch_error'];
    assert.equal(meta.schema,'aiterm.agent-launch-error.v1');
    assert.equal(meta.code,'AGENT_LAUNCH_UNCONFIRMED');
    assert.equal(meta.harness,'claude-code');
    assert.equal(meta.phase,'vendor_launcher');
    assert.equal(meta.launch_stage,'pane_send');
    assert.match(meta.error_name,/^[A-Za-z0-9_.-]{1,64}$/);
    assert.match(meta.cause_code,/^[A-Za-z0-9_.-]{1,64}$/);
    assert.ok(!JSON.stringify(meta).includes('SECRET'),'no prompt, argv or path in the answer');
  } finally {await client.close();fs.rmSync(dir,{recursive:true,force:true});}
});
