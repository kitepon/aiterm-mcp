import fs from 'node:fs';
import path from 'node:path';
import {selectSockDir} from './sock-dir.js';
import {resumeCheckpointSchema,resumeCheckpointSuffixes,resumeCheckpointRecord,resumeCheckpointRecordPath,
  validateResumeCheckpoint,encodeResumeCheckpoint,decodeResumeCheckpoint,resumeCheckpointDigest,RESUME_CHECKPOINT_FILE_BYTES,
  RESUME_CHECKPOINT_MAX_BYTES,type ResumeCheckpoint} from './resume-checkpoint.js';
import {loadMachine} from './state-machine.js';
const restoreState=loadMachine(new URL('./agent-resume-restore.machine.json',import.meta.url));
function refuse():never {throw new Error('RESUME_STATE_UNCONFIRMED');}
function directory(file:string,uid:number):void {
  const st=fs.lstatSync(file);
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==uid||(st.mode&0o077)!==0||fs.realpathSync(file)!==file)refuse();
}
function stable(a:fs.Stats,b:fs.Stats):boolean {
  return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
}
function readRecord(file:string,uid:number,optional:boolean):Buffer|null {
  let fd:number|undefined;
  try {
    let item:fs.Stats;
    try {item=fs.lstatSync(file);} catch(error){if(optional&&(error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
    if(item.isSymbolicLink()||fs.realpathSync(file)!==file)refuse();
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    const before=fs.fstatSync(fd);
    if(!before.isFile()||before.uid!==uid||(before.mode&0o077)!==0||before.size>RESUME_CHECKPOINT_FILE_BYTES)refuse();
    const bytes=Buffer.alloc(before.size);let offset=0;
    while(offset<bytes.length){const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!n)refuse();offset+=n;}
    const after=fs.fstatSync(fd);
    if(bytes.length!==before.size||!stable(before,after)||!stable(after,fs.lstatSync(file)))refuse();
    return bytes;
  } finally {if(fd!==undefined)fs.closeSync(fd);}
}
/** Validate the retained vendor file; state-directory inode is deliberately not the vendor identity. */
export function verifyResumeCheckpointRoots(bundle:ResumeCheckpoint):void {
  for(const record of bundle.records.filter(r=>r.kind==='proof')){
    const proof=JSON.parse(Buffer.from(record.bytes_base64,'base64').toString('utf8'));
    if(fs.realpathSync(proof.file)!==proof.file)refuse();
    const fd=fs.openSync(proof.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try {
      const before=fs.fstatSync(fd),prefix=Buffer.alloc(proof.prefix_bytes);
      if(!before.isFile()||before.uid!==bundle.scope.uid||(before.mode&0o022)!==0
        ||String(before.dev)!==proof.device||String(before.ino)!==proof.inode||before.size<proof.cursor)refuse();
      if(fs.readSync(fd,prefix,0,prefix.length,0)!==prefix.length||resumeCheckpointDigest(prefix)!==proof.prefix_sha256
        ||!stable(before,fs.fstatSync(fd))||!stable(before,fs.lstatSync(proof.file)))refuse();
    } finally {fs.closeSync(fd);}
  }
}
/** Caller owns source shutdown and restart prevention. This function never creates state or locks. */
export function createOfflineResumeCheckpoint(session_id:string,launch_id:string):Buffer {
  if(process.platform!=='linux'||typeof process.getuid!=='function')refuse();
  const state_base=process.env.AITERM_STATE_BASE,uid=process.getuid();
  if(!state_base||!path.isAbsolute(state_base)||path.normalize(state_base)!==state_base)refuse();
  directory(state_base,uid);
  const dir=path.join(state_base,`aiterm-mcp-${uid}`,'agents');directory(path.dirname(dir),uid);directory(dir,uid);
  // Parse target before deriving any path. Configuration/vendor fields are filled from selected metadata below.
  const provisional=resumeCheckpointSchema.shape.scope.parse({session_id,launch_id,uid,node_platform:'linux',state_base,
    socket:path.join(selectSockDir(),'claude.sock'),configuration_root:'/placeholder',vendor_session_id:'00000000-0000-4000-8000-000000000000'});
  const records:ResumeCheckpoint['records']=[],reads=new Map<string,Buffer|null>();let total=0;
  const read=(id:string,kind:keyof typeof resumeCheckpointSuffixes,optional=false)=>{
    const file=resumeCheckpointRecordPath(provisional,{launch_id:id,kind}),bytes=readRecord(file,uid,optional);
    reads.set(file,bytes);
    if(bytes){total+=Math.ceil(bytes.length/3)*4;if(total>RESUME_CHECKPOINT_MAX_BYTES||records.length>=512)refuse();records.push(resumeCheckpointRecord(id,kind,bytes));}return bytes;
  };
  read(launch_id,'generation');
  let id:string|undefined=launch_id;const seen=new Set<string>();let selected:any;
  while(id!==undefined){
    if(seen.has(id)||seen.size>=64||!/^[a-f0-9]{32}$/.test(id))refuse();seen.add(id);
    const m=JSON.parse(read(id,'metadata')!.toString('utf8'));selected??=m;
    for(const kind of Object.keys(resumeCheckpointSuffixes) as (keyof typeof resumeCheckpointSuffixes)[])
      if(kind!=='generation'&&kind!=='metadata')read(id,kind,true);
    id=m.resumed_from;
  }
  const bundle=validateResumeCheckpoint({schema:'aiterm.resume-checkpoint.v1',scope:{...provisional,
    configuration_root:selected.codex_home,vendor_session_id:selected.vendor_session_id},records});
  verifyResumeCheckpointRoots(bundle);
  for(const [file,bytes] of reads){const again=readRecord(file,uid,bytes===null);if(bytes===null?again!==null:!again?.equals(bytes))refuse();}
  return encodeResumeCheckpoint(bundle);
}

/** Caller holds the runtime's startup admission: no bootstrap, normal client, or second restore runs concurrently. */
export function restoreOfflineResumeCheckpoint(bytes:Buffer,expected:{session_id:string;launch_id:string;sha256:string},
  observeNative:()=>{state:'known';sessions:{session_id:string}[]}|{state:'unknown'}):'restored'|'already_restored' {
  const bundle=decodeResumeCheckpoint(bytes),scope=bundle.scope;
  if(process.platform!=='linux'||process.getuid?.()!==scope.uid||process.env.AITERM_STATE_BASE!==scope.state_base
    ||expected.session_id!==scope.session_id||expected.launch_id!==scope.launch_id||expected.sha256!==resumeCheckpointDigest(bytes)
    ||scope.socket!==path.join(selectSockDir(),'claude.sock'))refuse();
  directory(scope.state_base,scope.uid);verifyResumeCheckpointRoots(bundle);
  const absent=()=>{const n=observeNative();if(n.state!=='known'||n.sessions.some(s=>s.session_id===scope.session_id))refuse();};
  absent();
  const root=path.join(scope.state_base,`aiterm-mcp-${scope.uid}`),dir=path.join(root,'agents');
  for(const p of [root,dir]){try{fs.mkdirSync(p,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}directory(p,scope.uid);}
  const journal=path.join(dir,scope.session_id+'.resume-restore.json'),stage=path.join(dir,scope.session_id+'.resume-restore.d');
  const state={schema:'aiterm.resume-restore.v1',session_id:scope.session_id,launch_id:scope.launch_id,sha256:expected.sha256};
  let prior=readRecord(journal,scope.uid,true);
  const allowed=new Set(bundle.records.map(r=>path.basename(resumeCheckpointRecordPath(scope,r))));
  allowed.add(path.basename(journal));allowed.add(path.basename(stage));
  const names=()=>fs.readdirSync(dir).filter(n=>n.startsWith(scope.session_id+'.'));
  if(names().some(n=>!allowed.has(n)))refuse();
  if(prior){
    const value=JSON.parse(prior.toString('utf8'));
    if(JSON.stringify(value)!==JSON.stringify(state))refuse();
  }else if(names().some(n=>n!==path.basename(stage)))refuse();
  try{fs.mkdirSync(stage,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  directory(stage,scope.uid);
  for(const n of fs.readdirSync(stage)){
    if(!['journal.pending','record.pending'].includes(n))refuse();readRecord(path.join(stage,n),scope.uid,false);
    // A crash may leave this name hard-linked to an already published record.
    fs.unlinkSync(path.join(stage,n));
  }
  const syncDir=()=>{const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
  const publish=(file:string,data:Buffer,pending:string)=>{
    const tmp=path.join(stage,pending),fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
    try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    try{fs.linkSync(tmp,file);syncDir();}finally{fs.unlinkSync(tmp);}
  };
  if(restoreState(prior?'journaled':'fresh','JOURNAL'))publish(journal,Buffer.from(JSON.stringify(state)+'\n'),'journal.pending');
  const pointer=bundle.records.find(r=>r.kind==='generation')!;
  const current=bundle.records.find(r=>r.kind==='metadata'&&r.launch_id===scope.launch_id)!;
  const ordered=[pointer,...bundle.records.filter(r=>r!==pointer&&r!==current),current];
  let changed=false;
  // Detect every conflict before the first target-record write. Same-digest partial records remain exact-byte only.
  for(const r of ordered){const old=readRecord(resumeCheckpointRecordPath(scope,r),scope.uid,true);
    if(old&&!old.equals(Buffer.from(r.bytes_base64,'base64')))refuse();}
  for(const r of ordered){
    absent();const file=resumeCheckpointRecordPath(scope,r),data=Buffer.from(r.bytes_base64,'base64');
    if(readRecord(file,scope.uid,true))continue;
    publish(file,data,'record.pending');
    changed=true;
  }
  for(const r of ordered)if(!readRecord(resumeCheckpointRecordPath(scope,r),scope.uid,false)!.equals(Buffer.from(r.bytes_base64,'base64')))refuse();
  absent();return changed?'restored':'already_restored';
}
