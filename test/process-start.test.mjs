import './seat-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {processStartIdentity,processStartIdentities,readProcessStarts} from '../dist/process-start.js';
import fs from 'node:fs';

test('batched native births retain exact single-process identities and unknown entries',()=>{
 const ids=[process.pid,process.ppid,process.pid,-1,2147483647];
 const starts=processStartIdentities(ids,process.platform);
 assert.equal(starts[0],processStartIdentity(process.pid,process.platform));
 assert.equal(starts[1],processStartIdentity(process.ppid,process.platform));
 assert.ok(starts[0]);assert.equal(starts[2],starts[0]);
 assert.deepEqual(starts.slice(3),[null,null]);
 assert.deepEqual(processStartIdentities([],process.platform),[]);
});

test('the one-ps batch reports the same births as single POSIX reads',{skip:process.platform==='win32'},()=>{
 const ids=[process.pid,process.ppid,process.pid,-1,2147483647];
 const starts=processStartIdentities(ids,'darwin');
 assert.equal(starts[0],processStartIdentity(process.pid,'darwin'));
 assert.equal(starts[1],processStartIdentity(process.ppid,'darwin'));
 assert.ok(starts[0]);assert.equal(starts[2],starts[0]);
 assert.deepEqual(starts.slice(3),[null,null]);
});

test('Windows batched birth replies retain budgets and reject reordered, missing and malformed identities',t=>{
 let rows,readBudget;
 t.mock.method(childProcess,'spawnSync',(bin,args,options)=>{
  if(options?.env?.AITERMMCP_PROCESS_IDS)readBudget=options.timeout;
  const stdout=bin==='where.exe'?'C:\\Program Files\\PowerShell\\7\\pwsh.exe\r\n'
   :options?.env?.AITERMMCP_PROCESS_IDS?JSON.stringify(rows)
   :'{"edition":"Core","major":7}';
  return {status:0,stdout,stderr:''};
 });syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 rows=[{pid:11,start:'638976834123456789'},{pid:22,start:null}];
 assert.deepEqual(processStartIdentities([11,22],'win32'),['win32:638976834123456789',null]);
 assert.equal(readBudget,10000);
 const pair=rows;rows=rows.slice(0,1);
 assert.equal(processStartIdentity(11,'win32'),'win32:638976834123456789');
 assert.equal(readBudget,10000);
 rows=pair;
 processStartIdentities([11,22],'win32',2750);assert.equal(readBudget,2750);
 rows=rows.slice(0,1);
 processStartIdentity(11,'win32',1750);assert.equal(readBudget,1750);
 rows=pair;
 for(const invalid of [[...rows].reverse(),rows.slice(0,1),[{pid:11,start:638976834},{pid:22,start:null}],
  [{pid:11,start:'bad'},{pid:22,start:null}],[rows[0],rows[0]],null]){
  rows=invalid;assert.deepEqual(processStartIdentities([11,22],'win32'),[null,null]);
 }
});

const timedOut=Object.assign(new Error('secret argv'),{code:'ETIMEDOUT'});
const causes=[
 ['ETIMEDOUT',{error:timedOut,status:null,signal:'SIGTERM',stdout:'',stderr:'secret'},'code=ETIMEDOUT signal=SIGTERM stdout_bytes=0'],
 ['signal',{status:null,signal:'SIGKILL',stdout:'',stderr:'secret'},'signal=SIGKILL stdout_bytes=0'],
 ['non-zero status',{status:1,signal:null,stdout:'',stderr:'secret'},'status=1 stdout_bytes=0'],
];
const mockProbe=(t,reply)=>{
 t.mock.method(childProcess,'spawnSync',(bin,args,options)=>bin==='where.exe'?{status:0,stdout:'C:\\Program Files\\PowerShell\\7\\pwsh.exe\r\n',stderr:''}
  :bin==='/bin/ps'||options?.env?.AITERMMCP_PROCESS_IDS?reply():{status:0,stdout:'{"edition":"Core","major":7}',stderr:''});
 syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
};
for(const [cause,reply,detail] of [...causes,['parse failure',{status:0,signal:null,stdout:'garbage\n',stderr:''},'parse_failed stdout_bytes=8']])
 for(const platform of ['darwin','win32'])test(`a ${platform} birth read says why: ${cause}, without stderr or messages`,{skip:platform==='darwin'&&process.platform==='win32'},t=>{
  mockProbe(t,()=>reply);
  assert.deepEqual(readProcessStarts([process.pid],platform),[{start:null,detail}]);
 });
test('a missing pid is named missing_pid on every platform',t=>{
 assert.deepEqual(readProcessStarts([2147483647],'linux'),[{start:null,detail:'missing_pid'}]);
 mockProbe(t,()=>({status:0,signal:null,stdout:'[{"pid":11,"start":null}]',stderr:''}));
 assert.deepEqual(readProcessStarts([11],'win32'),[{start:null,detail:'missing_pid'}]);
 if(process.platform!=='win32')assert.deepEqual(readProcessStarts([2147483647],'darwin'),[{start:null,detail:'missing_pid'}]);
});
test('a Linux birth read reports the OS code or a parse failure',{skip:process.platform!=='linux'},t=>{
 const read=fs.readFileSync;let fault;
 t.mock.method(fs,'readFileSync',function(file,...args){
  if(String(file)!=='/proc/11/stat')return read(file,...args);
  if(fault)throw Object.assign(new Error('secret'),{code:fault});
  return 'garbage';
 });syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 assert.deepEqual(readProcessStarts([11],'linux'),[{start:null,detail:'parse_failed'}]);
 fault='EACCES';assert.deepEqual(readProcessStarts([11],'linux'),[{start:null,detail:'code=EACCES'}]);
});
