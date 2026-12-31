import './seat-env.mjs';
// native-runtime.md "macOSのps": a ps stuck in uninterruptible wait never closes, so the deadline alone settles the read.
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {spawnCollect} from '../dist/spawn-collect.js';
import {readRuntimeProcessesShared,ProcessProbeError} from '../dist/process-runtime.js';

const skip=process.platform==='win32'?'POSIX fixture':false;
/** The next spawn starts a child that ignores kill(), as a process in uninterruptible wait does. */
function stuckSpawn(t,script){
 const spawn=childProcess.spawn;const children=[];
 const mock=t.mock.method(childProcess,'spawn',function(){
  mock.mock.restore();syncBuiltinESMExports();
  const child=spawn('/bin/sh',['-c',script],{stdio:['ignore','pipe','pipe']});
  const kill=child.kill.bind(child);child.kill=()=>true;children.push({child,kill});return child;
 });
 syncBuiltinESMExports();
 t.after(()=>{for(const {kill} of children)kill('SIGKILL');t.mock.restoreAll();syncBuiltinESMExports();});
 return children;
}

test('the deadline settles a child that cannot be killed, once, while another read is answered',{skip,timeout:10000},async t=>{
 const children=stuckSpawn(t,'sleep 1; echo late');
 // The deadline fires only when the test says so: on a busy runner the other command took longer than 200 ms itself.
 t.mock.timers.enable({apis:['setTimeout']});
 let settled=0;
 const stuck=spawnCollect('/bin/ps',[],{timeout:200,maxBuffer:1024}).then(result=>{settled++;return result;});
 const other=await spawnCollect('/bin/sh',['-c','echo answered'],{timeout:5000,maxBuffer:1024});
 assert.equal(other.stdout,'answered\n');
 assert.equal(settled,0,'the other request was answered first');
 t.mock.timers.tick(200);
 const result=await stuck;
 assert.equal(result.error?.code,'ETIMEDOUT');
 assert.equal(children[0].child.exitCode,null,'settled while the child still ran');
 await new Promise(resolve=>children[0].child.once('exit',resolve));
 assert.equal(settled,1);
 assert.equal(result.stdout,'','late output is ignored');
});

test('a stuck shared table read is unknown after its deadline and the next read works',{skip,timeout:10000},async t=>{
 stuckSpawn(t,'exec sleep 30');
 t.mock.timers.enable({apis:['setTimeout']});
 const stuck=assert.rejects(readRuntimeProcessesShared(),error=>error instanceof ProcessProbeError&&error.processFailure.code==='ETIMEDOUT');
 t.mock.timers.tick(60000);
 await stuck;
 t.mock.timers.reset();
 // The next read answers from a fixture, so a slow ps on the host cannot time this test out.
 stuckSpawn(t,`echo '${process.pid} 1 ${process.pid} S Mon Jan  1 00:00:00 2024 0:00.00 node'`);
 assert.ok((await readRuntimeProcessesShared()).some(row=>row.pid===process.pid));
});
