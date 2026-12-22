import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {project,layer,openProject,motionLayer} from '../apps/motion-engine/src/studio/scene.js';
import {studioTool} from '../apps/motion-engine/src/studio/studio-tools.mjs';
import {handleToolCall} from '../apps/motion-engine/mcp/server.mjs';

test('Layout read is host-scoped and compact. CLI and MCP agree without publishing labels, copy or media.',async t=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'layout-brief-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const scene=project(),assetPath=join(dir,scene.id+'.motion.json');
  scene.motions=[{schema:'clickmotion.component/1',id:'reel',name:'Private',version:1,width:840,height:100,
    inputs:{},parts:[{kind:'text',text:'PRIVATE_STRING',size:72,color:'#ffffff',width:240}]}];
  const title=motionLayer(scene,'reel');
  scene.shots[0].objects.push(title,...Array.from({length:5},(_,i)=>layer('text',{label:'Private',text:'private',x:-200,y:60+100*i,size:16})));
  const original=JSON.stringify(openProject(scene).serialize());
  fs.writeFileSync(assetPath,original);
  const args={action:'studio-read',view:'layout',assetPath};
  const read=extra=>studioTool({...args,...extra},assetPath);
  assert.equal((await studioTool(args,'other.motion.json')).error,'STUDIO_ACCESS_DENIED');
  assert.equal((await read({aspect:'square'})).error,'INVALID_ASPECT');
  assert.equal((await read({offset:-1})).error,'INVALID_OFFSET');
  assert.equal((await read({objectId:'missing'})).error,'OBJECT_NOT_FOUND');
  const page=await read({});
  assert.equal(page.issues.length,6);
  assert.equal(page.nextOffset,6);
  assert.ok(page.total>=22);
  assert.doesNotMatch(JSON.stringify(page),/private|\.motion\.json/i);
  const next=await read({offset:6});
  assert.ok(!page.issues.some(i=>next.issues.some(j=>JSON.stringify(i)===JSON.stringify(j))));
  const objectId=title.id;
  const prev=process.env.CLICKMOTION_STUDIO_PROJECT;
  process.env.CLICKMOTION_STUDIO_PROJECT=assetPath;
  t.after(()=>{if(prev===undefined)delete process.env.CLICKMOTION_STUDIO_PROJECT;else process.env.CLICKMOTION_STUDIO_PROJECT=prev;});
  const reply=await handleToolCall('edit_media',{...args,objectId,aspect:'portrait'});
  const cli=JSON.parse(execFileSync(process.execPath,['apps/motion-engine/src/cli.mjs','studio-edit','--file',assetPath,
    '--view','layout','--object',objectId,'--aspect','portrait'],{encoding:'utf8',windowsHide:true}));
  assert.deepEqual(reply.structuredContent,cli);
  assert.deepEqual(cli.issues,[{aspect:'portrait',code:'squeeze',id:objectId,part:'p1',at:0,count:180}]);
  assert.equal(fs.readFileSync(assetPath,'utf8'),original);
  assert.equal(fs.readdirSync(dir).length,1);
});
