import "./seat-env.mjs";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { loadAgentMetadata } from "../dist/agent-metadata-reader.js";
import { agentMetadataPath } from "../dist/agent-shared.js";
import { agentAcpMachineFilePath, readAcpMachineState } from "../dist/acp-machine-stream.js";
import { closeSession, openAgentWithInitialPrompt, sendAgentMessage } from "../dist/core.js";
const FMT="#{pane_pid}\t#{pane_dead}";
const BODY="MACHINE-BODY";
function makeFakeGrokCli(dir, stateFile, logFile) {
  const scriptPath = path.join(dir, process.platform === "win32" ? "fake-grok.cmd" : "fake-grok.mjs");
  const body = `#!/usr/bin/env node
import * as fs from "node:fs";
import * as readline from "node:readline";
import { randomUUID } from "node:crypto";

const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(logFile)};
const args = process.argv.slice(2);
if (args[0] !== "agent" || args[1] !== "stdio") {
  process.stderr.write("unexpected args: " + JSON.stringify(args) + "\\n");
  process.exit(2);
}

const loadDb = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return { sessions: {} }; } };
const saveDb = (db) => fs.writeFileSync(stateFile, JSON.stringify(db));
const logEvent = (ev) => fs.appendFileSync(logFile, JSON.stringify(ev) + "\\n");
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

let activeSessionId = null;
let currentModel = "grok-4.6";
let currentEffort = "high";

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (raw) => {
  if (!raw.trim()) return;
  const msg = JSON.parse(raw);
  logEvent({ method: msg.method ?? null, id: msg.id ?? null, params: msg.params ?? null });

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
        authMethods: [{ id: "cached_token", name: "Cached Token" }],
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    const sid = randomUUID();
    activeSessionId = sid;
    const db = loadDb();
    db.sessions[sid] = { history: [] };
    saveDb(db);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: sid,
        configOptions: [
          { id: "model", currentValue: currentModel, options: [{ value: "grok-4.6" }, { value: "grok-4.7" }] },
          { id: "reasoning_effort", currentValue: currentEffort, options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/load") {
    const sid = msg.params?.sessionId;
    const db = loadDb();
    if (!sid || !db.sessions[sid]) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Path not found.", data: { code: "FS_NOT_FOUND" } } });
      return;
    }
    activeSessionId = sid;
    for (const oldText of db.sessions[sid].history) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: oldText } } },
      });
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        configOptions: [
          { id: "model", currentValue: currentModel },
          { id: "reasoning_effort", currentValue: currentEffort },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (msg.params?.configId === "model") currentModel = String(msg.params.value);
    if (msg.params?.configId === "reasoning_effort") currentEffort = String(msg.params.value);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    // "HOLD" keeps the turn running so the next send takes the steer path.
    const hold = (msg.params?.prompt ?? []).some(b => b.type === "text" && b.text.includes("HOLD")) ? 15000 : 0;
    const prompt = msg.params?.prompt ?? [];
    const textPart = prompt.filter(b => b.type === "text").map(b => b.text).join(" ");
    const imgCount = prompt.filter(b => b.type === "image" && typeof b.data === "string" && b.mimeType === "image/png").length;
    const reply = \`GROK[model=\${currentModel},effort=\${currentEffort},imgs=\${imgCount}]: \${textPart.trim().slice(-40)}\`;
    const db = loadDb();
    if (db.sessions[activeSessionId]) {
      db.sessions[activeSessionId].history.push(reply);
      saveDb(db);
    }
    setTimeout(() => {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: activeSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }, hold);
  }
});
`;
  if (process.platform === "win32") {
    const mjsPath = path.join(dir, "fake-grok.mjs");
    fs.writeFileSync(mjsPath, body, { mode: 0o755 });
    fs.writeFileSync(scriptPath, `@echo off\r\n"${process.execPath}" "${mjsPath}" %*\r\n`);
  } else {
    fs.writeFileSync(scriptPath, body, { mode: 0o755 });
  }
  return scriptPath;
}


for (const receipt of [true,false]) for (const mode of ["malformed","rcfail","vanish"]) for (const site of ["pre_input","post_consumed"]) for (const via of ["dispatch","steer"]) if (receipt || mode!=="vanish") test("machine "+(receipt?"":"no receipt ")+via+" "+mode+" @ "+site,{skip:process.platform==="win32"?"POSIX tmux fixture":false,timeout:90000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"p12-gm-"));
  const stateFile=path.join(dir,"db.json"),logFile=path.join(dir,"ev.jsonl");
  const fakeBin=makeFakeGrokCli(dir,stateFile,logFile);
  const prev=process.env.GROK_BIN;process.env.GROK_BIN=fakeBin;
  const gh=path.join(process.env.HOME,".grok");fs.mkdirSync(gh,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(gh,"auth.json"),JSON.stringify({access_token:"t"}),{mode:0o600});
  const sid="grk-p12-"+process.pid+"-"+Math.random().toString(36).slice(2,6);
  try{
    await openAgentWithInitialPrompt("grok",{session_name:sid,cwd:dir,grok_harness:"grok-machine",model:"grok-4.7",reasoning_effort:"xhigh",prompt:via==="steer"?"HOLD T1":"T1"});
    if(!receipt){const m=loadAgentMetadata(sid);fs.rmSync(agentMetadataPath(sid,m.launch_id).replace(/\.agent\.json$/,".resume-native.json"),{force:true});}
    const consumed=()=>fs.existsSync(logFile)&&fs.readFileSync(logFile,"utf8").includes(BODY);
    // The machine host's own receipt: its input cursor passed the line carrying BODY (a steer reaches the CLI only later).
    const hostConsumed=()=>{const m=loadAgentMetadata(sid);const input=fs.readFileSync(agentAcpMachineFilePath(sid,m.launch_id,"input"),"utf8");
      const at=input.indexOf(BODY);return at>=0&&(readAcpMachineState({aiterm_session:sid,launch_id:m.launch_id})?.input_bytes_consumed??0)>Buffer.byteLength(input.slice(0,at));};
    const st={fired:false,count:0};let probing=false;const spawn=childProcess.spawnSync;
    t.mock.method(childProcess,"spawnSync",function(bin,args,o){
      if(!st.fired&&!probing&&Array.isArray(args)&&args.includes("display-message")&&args.includes(FMT)){
        probing=true;let want;try{want=site==="post_consumed"?hostConsumed():!consumed();}catch{want=false;}finally{probing=false;}
        if(want){st.fired=true;st.consumedAtFire=consumed();
          if(mode==="malformed")return {status:0,stdout:"\t\n",stderr:"",signal:null,pid:0,output:[null,"\t\n",""]};
          if(mode==="rcfail")return {status:1,stdout:"",stderr:"fixture: busy\n",signal:null,pid:0,output:[null,"","fixture: busy\n"]};
          spawn(bin,[...args.slice(0,args.indexOf("display-message")),"kill-session","-t",sid],o);return spawn(bin,args,o);}
      }
      return spawn(bin,args,o);});
    syncBuiltinESMExports();
    let out;
    try{const r=await sendAgentMessage(sid,BODY);out={threw:false,steered:r.schema.includes("steer")};}
    catch(e){out={threw:true,cls:e.constructor.name,code:String(e.message).split(":")[0].slice(0,40),input:e.resumeFailure?.input??null,reason:e.resumeFailure?.reason??null};}
    if(site==="pre_input"){
      assert.equal(st.fired,true);
      assert.equal(out.threw,true);assert.equal(out.cls,"AgentResumeError");
      assert.equal(out.input,"not_sent","input");
      assert.equal(out.reason,mode==="vanish"?"native_replaced":"identity_unknown","reason");
      assert.equal(consumed(),false,"effect: nothing reached the host");
    }else{
      // Once the host consumed the body, a machine seat does no further native/tmux probe.
      assert.equal(out.threw,false,JSON.stringify(out));
      assert.equal(out.steered,via==="steer","path");
      assert.equal(st.fired,false,"no post-consumption probe");
      assert.equal(hostConsumed(),true,"effect: the host consumed the body");
    }
    assert.equal(fs.readFileSync(logFile,"utf8").split(BODY).length-1<=1,true,"no replay: at most one prompt carries the body");
  }finally{t.mock.restoreAll();syncBuiltinESMExports();try{closeSession(sid)}catch{}
    if(prev===undefined)delete process.env.GROK_BIN;else process.env.GROK_BIN=prev;
    try{fs.rmSync(dir,{recursive:true,force:true})}catch{}}
});
