import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createMediaEditSession } from '../media/edit-media.mjs';
import { loadTiming } from '../media/delivery-timing.mjs';
import { sha256File } from '../media/inspect-media.mjs';
import { isMovie } from '../media/local-patch.mjs';
import { sendFile } from '../render/stage-host.mjs';

const kinds = ['focus', 'hold', 'replace'];
const versions = ['original', ...kinds];
const must = result => {
  if (!result.ok) throw new Error(result.error);
  return result;
};
const open = dir => createMediaEditSession({ assetPath:path.join(dir,'original.mp4'), workspaceDir:dir });

// The lab accepts two explicitly selected, flattened movies on the same clock.
// Neither review notes nor HTTP requests can specify additional input paths.
function request(info, dir, kind) {
  const { videoSha256, startMs, replacementSha256, bbox } = info;
  const note = { segmentId:'movie', tMs:startMs, bbox, note:'这里多停一秒' };
  if (kind === 'hold') return { brief:{ videoSha256, clock:'output-ms', notes:[note] } };
  const patch = { kind, startMs, durationMs:1000 };
  if (kind === 'focus') patch.bbox = bbox;
  if (kind === 'replace') Object.assign(patch, {
    replacementPath:path.join(dir,'take.mp4'), replacementSha256, inMs:startMs,
  });
  return { videoSha256, patch };
}

async function propose(session, dir, info, kind, baseRevision) {
  return must(await session.proposeLocal({ ...request(info, dir, kind), baseRevision }));
}

export async function prepareLab(movie, take, dest, click = 3) {
  const dir = path.resolve(dest);
  if (![movie, take].every(file => isMovie(file) && isMovie(fs.realpathSync(file)))) {
    throw new Error('请选择两份已经导出的 MP4');
  }
  const timing = must(await loadTiming(movie, { allowed:true, allowTiming:true }, sha256File));
  const startMs = timing.data.clicksMs[click - 1];
  if (!Number.isSafeInteger(click) || startMs == null || startMs + 1000 > timing.data.durationMs) {
    throw new Error('请选择离片尾至少一秒的点击');
  }
  if (timing.data.hasRedactions) throw new Error('演示页只接受没有遮挡的主片，请先人工核对要替换的区域');
  fs.mkdirSync(dir);
  fs.copyFileSync(movie, path.join(dir, 'original.mp4'));
  fs.copyFileSync(take, path.join(dir, 'take.mp4'));
  const session = await open(dir);
  const { durationMs, videoEndMs, width, height, fps, hasAudio } = session.getState().sourceMeta;
  const endMs = startMs + 1000;
  const info = { click, startMs, endMs, durationMs, width, height, fps, hasAudio,
    bbox:{ nx:.44, ny:.20, nw:.28, nh:.30 }, videoSha256:timing.digest,
    replacementSha256:await sha256File(path.join(dir,'take.mp4')), previews:{} };
  const ranges = [{ startMs:0, endMs:startMs }, { startMs:endMs, endMs:Math.min(durationMs, videoEndMs) }]
    .filter(r => r.startMs < r.endMs);
  const { revision } = must(session.protect({ expectedRevision:0, ranges }));
  for (const kind of kinds) {
    const { draftId } = await propose(session, dir, info, kind, revision);
    const rendered = must(await session.renderDraft(draftId, path.join(dir, kind+'.mp4')));
    info.previews[kind] = rendered.outputMeta.digest;
  }
  const ff = (...args) => execFileSync('ffmpeg', ['-nostdin','-v','error','-n', ...args], {windowsHide:true});
  for (const v of versions) {
    ff('-ss', String((startMs+400)/1000), '-i',path.join(dir,v+'.mp4'),'-frames:v','1',
      '-vf','scale=320:-2', '-q:v','2',path.join(dir,v+'.jpg'));
  }
  ff('-i',path.join(dir,'original.mp4'),'-vf',`fps=12000/${videoEndMs},scale=184:-2`,
    '-frames:v','12','-q:v','3',path.join(dir,'frame-%02d.jpg'));
  const page = fs.readFileSync(new URL('./patch-lab.html',import.meta.url),'utf8');
  const { videoSha256, replacementSha256, previews, ...publicInfo } = info;
  fs.writeFileSync(path.join(dir,'review.json'), JSON.stringify(info,null,2));
  fs.writeFileSync(path.join(dir,'index.html'), page.replace('/*LAB_DATA*/null', JSON.stringify(publicInfo)));
  return dir;
}

// Every action reopens the actual workspace. Reloads and server restarts use the
// same revision and redo chain as edit_media. The offline HTML is comparison-only.
export async function startLab(dir) {
  dir = path.resolve(dir);
  const info = JSON.parse(fs.readFileSync(path.join(dir,'review.json'),'utf8'));
  const files = new Set(['index.html', ...versions.flatMap(v => [v+'.mp4',v+'.jpg']),
    ...Array.from({length:12}, (_,i) => 'frame-'+String(i+1).padStart(2,'0')+'.jpg')]);
  for (const [v, digest] of [['original',info.videoSha256],['take',info.replacementSha256],
      ...kinds.map(k => [k,info.previews[k]])]) {
    if (await sha256File(path.join(dir,v+'.mp4')) !== digest) throw new Error('样片已改变，请重新生成对照工程');
  }
  function status(session) {
    const { revision, canUndo, canRedo, activeClips, sourceMeta } = session.getState();
    if (sourceMeta.digest !== info.videoSha256) throw new Error('SOURCE_CHANGED');
    const active = activeClips[0].patches?.[0]?.kind ?? 'original';
    return { revision, canUndo, canRedo, active, available:session.localDrafts().map(d => d.change.kind) };
  }
  async function act(action, kind, revision) {
    const session = await open(dir);
    const current = status(session);
    if (action === 'state') return current;
    if (current.revision !== revision) throw new Error('REVISION_CONFLICT');
    if (action === 'undo' || action === 'redo') {
      // Only rebase proposals that have not been rejected. They still refer
      // to the very same original, previews and protected time interval.
      const previous = session.localDrafts({ includeStale:true });
      must(session[action]({expectedRevision:revision}));
      if (action === 'undo') {
        const last = Math.max(...previous.map(d => d.baseRevision));
        for (const draft of previous.filter(d => d.baseRevision === last)) {
          await propose(session, dir, info, draft.change.kind, revision+1);
        }
      }
    } else {
      if (current.active !== 'original' || !kinds.includes(kind)) throw new Error('INVALID_SELECTION');
      const draft = session.localDrafts().find(d => d.change.kind === kind);
      if (action === 'propose' && !draft) await propose(session, dir, info, kind, revision);
      else if (action === 'apply' && draft) {
        if (await sha256File(path.join(dir,kind+'.mp4')) !== info.previews[kind]) throw new Error('PREVIEW_CHANGED');
        must(session.apply(draft.draftId,{expectedRevision:revision}));
      } else if (action === 'reject' && draft) must(session.reject({draftId:draft.draftId,expectedRevision:revision}));
      else throw new Error('DRAFT_STALE');
    }
    return status(session);
  }

  const root = '/' + randomUUID() + '/';
  let host, busy = false;
  const server = http.createServer(async (req,res) => {
    const fail = status => { res.writeHead(status); res.end(); };
    if (req.headers.host !== host || !req.url.startsWith(root)) return fail(404);
    const name = req.url.slice(root.length) || 'index.html';
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    if (['GET','HEAD'].includes(req.method) && files.has(name)) {
      const file = path.join(dir,name);
      if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) return fail(404);
      return sendFile(req,res,file,false);
    }
    const match = /^(state|apply|reject|propose|undo|redo)\/(focus|hold|replace|original)\/(\d+)$/.exec(name);
    if (!match) return fail(404);
    if (req.method !== 'POST' || req.headers.origin !== 'http://'+host) return fail(403);
    if (busy) return fail(409);
    busy = true;
    try {
      const data = await act(match[1],match[2],Number(match[3]));
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(data));
    } catch (error) {
      console.warn(error.message);
      fail(409);
    } finally { busy = false; }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  host = '127.0.0.1:'+server.address().port;
  return { url:'http://'+host+root, close:() => new Promise(resolve => server.close(resolve)) };
}
