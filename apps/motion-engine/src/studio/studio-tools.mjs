import {actionBrief} from './recording.js';
import {focusBrief} from './focus.js';
import fs from 'node:fs';
import path from 'node:path';
import {openProject} from './scene.js';
import {readObjects,reviewChanges} from './proposals.js';
import {readParts} from './part-brief.mjs';
import {readCuts,reviewCut} from './cut-edit.mjs';
import {readSelects} from './selects.js';
import {readDialogue} from './dialogue-media.mjs';
import {readCaptions,reviewCaptions} from './captions.js';
import {previewAssembly} from './rough-cut.js';

// The MCP host selects one saved project. Tool arguments cannot grant access.
// No media lookup, new files, persistence, code execution or export here.
export function studioTool(args,allowed){
  if(!allowed || typeof args.assetPath!=='string'|| !allowed.endsWith('.motion.json') ||
    path.resolve(args.assetPath)!==path.resolve(allowed))return {ok:false,error:'STUDIO_ACCESS_DENIED'};
  try{
    const stat=fs.lstatSync(allowed);
    if(!stat.isFile() || stat.size>32*1024*1024)throw new Error();
    const data=JSON.parse(fs.readFileSync(allowed,'utf8'));
    const studio=openProject(data);
    const timeline=studio.getState().timeline;
    if(timeline.aiScope||args.view==='focus'||args.proposal?.scope!==undefined){
      if(args.action==='studio-read')return {ok:true,...focusBrief(timeline,args)};
      if(args.action!=='studio-propose')throw new Error('INVALID_ACTION');
      const {diff,conflicts,revision}=reviewChanges(studio,args.proposal);
      return {ok:true,revision,diff,conflicts,applied:false};
    }
    if(args.action==='studio-read'){
      if(args.view==='actions')return {ok:true,...actionBrief(timeline,args)};
      if(args.view==='captions')return {ok:true,...readCaptions(studio.getState().timeline,args)};
      if(args.view==='dialogue')return {ok:true,...readDialogue(studio.getState().timeline,args)};
      if(args.view==='selects')return {ok:true,...readSelects(studio.getState().timeline,args)};
      if(args.view==='layout')return import('./layout-brief.mjs')
        .then(({readLayout})=>readLayout(studio.getState().timeline,args))
        .catch(()=>({ok:false,error:'LAYOUT_INSPECTION_FAILED'}));
      const read=args.view==='clips'?readCuts:args.view==='parts'?readParts:readObjects;
      return {ok:true,...read(studio.getState().timeline,args)};
    }
    if(args.action!=='studio-propose')throw new Error();
    if(args.proposal?.captions!==undefined)return {ok:true,applied:false,diff:reviewCaptions(studio.getState().timeline,args.proposal)};
    if(args.proposal?.assembly!==undefined)return previewAssembly(studio.getState().timeline,args.proposal);
    if(args.proposal?.cut)return {ok:true,mediaVerified:false,...reviewCut(studio,args.proposal).report};
    const {diff,conflicts,revision}=reviewChanges(studio,args.proposal);
    return {ok:true,revision,diff,conflicts,applied:false};
  }catch(e){
    return {ok:false,error:/^[A-Z_]+$/.test(e.message)?e.message:'INVALID_PROJECT_OR_PROPOSAL'};
  }
}
