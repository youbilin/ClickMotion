import fs from 'node:fs';
import path from 'node:path';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates ClickMotion's intentionally minimal Web Review Player (`review.html`).
 * Contains ONLY:
 * - full-aspect video player + scrubber
 * - transparent canvas overlay to click/drag a bbox & enter 1 concise revision note at a timestamp
 * - structured annotation list + 1-click Copy Revision Brief button
 */
export function generateReviewPlayer({
  outputPath,
  videoFile = './master.mp4',
  timeline = {},
  title = 'ClickMotion Review',
  evidence = [],
  editDecisions = [],
  timing = null,
  videoDigest = '',
} = {}) {
  const absOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const segmentsMeta = (timeline.segments || []).map((s) => ({
    id: s.id,
    primitive: s.primitive,
    startMs: s.startMs,
    endMs: s.endMs,
  }));
  const evidenceMeta = Array.isArray(evidence) ? evidence : [];
  const decisionsMeta = Array.isArray(editDecisions) ? editDecisions : [];

  const html = `<!DOCTYPE html>
<html lang="${timing ? 'zh-CN' : 'en'}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — ClickMotion Review</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0; padding: 24px; background: #0c0e12; color: #f1f5f9;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Noto Sans SC", sans-serif;
      display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 20px; min-height: 100vh;
    }
    .player-col { display: flex; flex-direction: column; gap: 12px; }
    .stage-wrap {
      position: relative; width: 100%; aspect-ratio: ${timeline.width && timeline.height ? `${timeline.width} / ${timeline.height}` : '16 / 9'};
      background: #000; border-radius: 10px; overflow: hidden; border: 1px solid #222631;
    }
    video { width: 100%; height: 100%; display: block; object-fit: contain; }
    canvas#overlay { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; }
    .controls { display: flex; align-items: center; gap: 12px; background: #14171f; padding: 10px 14px; border-radius: 10px; border: 1px solid #222631; }
    .controls button {
      background: #d97757; color: #fff; border: 0; border-radius: 6px; padding: 7px 14px;
      font-size: 13px; font-weight: 600; cursor: pointer;
    }
    input[type="range"] { flex: 1; accent-color: #d97757; }
    .time { font-family: ui-monospace, monospace; font-size: 13px; color: #94a3b8; min-width: 110px; text-align: right; }
    .side-col {
      background: #14171f; border: 1px solid #222631; border-radius: 10px; padding: 16px;
      display: flex; flex-direction: column; gap: 12px; max-height: calc(100vh - 48px);
    }
    .side-col h2 { margin: 0; font-size: 15px; font-weight: 600; }
    .hint { margin: 0; font-size: 12px; color: #94a3b8; line-height: 1.5; }
    .notes-list { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
    .note-item {
      background: #0f1218; border: 1px solid #222631; border-radius: 8px; padding: 10px;
      font-size: 13px; cursor: pointer;
    }
    .note-meta { font-family: ui-monospace, monospace; font-size: 11px; color: #d97757; margin-bottom: 4px; display: flex; justify-content: space-between; }
    .copy-btn {
      background: #1f2430; color: #f8fafc; border: 1px solid #334155; border-radius: 8px;
      padding: 10px 12px; font-size: 13px; font-weight: 600; cursor: pointer;
    }
    .copy-btn:hover { background: #293040; }
    @media (max-width: 980px) { body { grid-template-columns: 1fr; } }
    .delivery { grid-template-columns:minmax(0,1fr) minmax(290px,340px); align-items:start; min-height:auto; gap:24px;
      max-width:1600px; margin:auto; padding:clamp(16px,3vw,42px); background:#111318; color:#f4f6fa; font-family:"Segoe UI Variable","Microsoft YaHei UI",sans-serif; }
    .delivery header { display:flex; grid-column:1/-1; align-items:center; gap:14px; flex-wrap:wrap; }
    .delivery header strong { font-size:19px; letter-spacing:-.6px; }
    .delivery header span { color:#b5bdcc; font-size:14px; }
    .delivery header small { margin-left:auto; color:#74daca; font-size:13px; }
    .delivery .side-col { background:#1b1e25; border:1px solid #30343c; max-height:calc(100vh - 132px); padding:20px; gap:14px; border-radius:16px; }
    .delivery .player-col, .delivery .side-col { min-width:0; }
    .delivery .controls { background:#20232b; border:0; padding:12px; }
    .delivery input { accent-color:#64dcca; min-width:40px; }
    .delivery .controls button { background:#9ae8da; color:#0d2826; }
    .delivery .hint { color:#aeb9c8; line-height:1.75; }
    .delivery .note-meta { color:#9ae8da; font-size:12px; }
    .delivery .notes-list { min-height:52px; flex:auto; overflow-wrap:anywhere; }
    .delivery .notes-list:empty::after { content:"还没有批注"; font-size:13px; color:#aeb9c8; }
    #points { flex:none; display:grid; gap:3px; }
    #points button { font:inherit; font-size:13px; text-align:left; color:#edf4fa; background:#232731; display:flex; align-items:center; gap:9px;
      border:1px solid transparent; border-radius:8px; padding:12px; cursor:pointer; }
    #points button:before { content:""; width:7px; height:7px; transform:rotate(45deg); background:#71ddca; }
    #points .gap:before { background:#f5b770; border-radius:50%; }
    #points button:hover, #points button[aria-pressed=true] { border-color:#508f8b; background:#233938; }
    #points time { margin-left:auto; color:#c8d3e0; font-variant-numeric:tabular-nums; }
    #pages { display:flex; align-items:center; justify-content:space-between; font-size:12px; }
    #pages[hidden] { display:none; }
    #pages button { font:inherit; cursor:pointer; background:transparent; color:#9ae8da; border:0; }
    #pages button:disabled { opacity:.4; }
    @media (max-width:980px) { .delivery { grid-template-columns: minmax(0,1fr); gap:16px; } .delivery .side-col { max-height:none; } }
    @media (max-width:520px) { .delivery .controls { gap:7px; padding:9px; } .delivery .controls button { padding:7px 10px; } .delivery .time {font-size:12px; min-width:0;} }
  </style>
</head>
<body class="${timing ? 'delivery' : ''}">
  ${timing ? `<header><strong>ClickMotion</strong><span>${escapeHtml(title)}</span><small>本地审片 · ${(timing.durationMs/1000).toFixed(2)} 秒</small></header>` : ''}
  <div class="player-col">
    <div class="stage-wrap">
      <video id="video" src="${escapeHtml(videoFile)}" preload="metadata" playsinline></video>
      <canvas id="overlay"></canvas>
    </div>
    <div class="controls">
      <button id="playBtn">${timing ? '播放' : 'Play'}</button>
      <input id="scrubber" aria-label="${timing ? '播放位置' : 'Position'}" type="range" min="0" max="1000" value="0" />
      <span id="timeLabel" class="time">0.00s / 0.00s</span>
    </div>
  </div>
  <aside class="side-col">
    ${timing ? `<h2>成片时间点</h2>
      <p class="hint">${timing.clicksMs.length} 次点击 · ${timing.cameraGapsMs.length} 处摄像头空档${timing.hasRedactions ? ' · 有遮挡' : ''}<br>点选定位，再播放确认操作结果。</p>
      <div id="points"></div><div id="pages" hidden><button id="prev">上一页</button><span></span><button id="next">下一页</button></div>
      <h2>修改批注</h2><p class="hint">在画面上拖框写下修改要求。离开页面前请复制批注，保留时间和选区。</p>` :
      `<h2>Revision Notes (${escapeHtml(title)})</h2>
      <p class="hint">Drag any box directly on the video frame to pin a timestamped visual note, then copy the structured brief for AI revision.</p>`}
    <div id="notesList" class="notes-list"></div>
    ${evidenceMeta.length || decisionsMeta.length ? '<div id="evidencePanel" class="notes-list" aria-label="Evidence and Cut Decisions"></div>' : ''}
    <button id="copyBtn" class="copy-btn">${timing ? '复制修改批注' : 'Copy Revision Brief'}</button>
  </aside>
  <script>
    const SEGMENTS = ${JSON.stringify(segmentsMeta)};
    const EVIDENCE = ${JSON.stringify(evidenceMeta)};
    const EDIT_DECISIONS = ${JSON.stringify(decisionsMeta)};
    const video = document.getElementById('video');
    const canvas = document.getElementById('overlay');
    const ctx = canvas.getContext('2d');
    const playBtn = document.getElementById('playBtn');
    const scrubber = document.getElementById('scrubber');
    const timeLabel = document.getElementById('timeLabel');
    const notesList = document.getElementById('notesList');
    const evidencePanel = document.getElementById('evidencePanel');
    const copyBtn = document.getElementById('copyBtn');
    const timing = ${JSON.stringify(timing).replace(/</g,'\\u003c')};
    const digest = ${JSON.stringify(videoDigest).replace(/</g,'\\u003c')};
    if (timing) {
      const rows = [
        ...timing.clicksMs.map((at,i) => ({at,label:'点击 '+(i+1)})),
        ...timing.cameraGapsMs.map(([at,b]) => ({at,label:'摄像头空档 · '+(b-at)+' ms',gap:true})),
      ].sort((a,b) => a.at-b.at);
      const points = document.getElementById('points');
      const pages = document.getElementById('pages');
      const size = 6;
      let first = 0, selected;
      function paint() {
        points.textContent = rows.length ? '' : '没有可定位的点击或空档';
        for (const row of rows.slice(first,first+size)) {
          const btn = document.createElement('button');
          btn.textContent = row.label;
          btn.className = row.gap ? 'gap' : 'click';
          btn.setAttribute('aria-pressed',String(row === selected));
          const clock = document.createElement('time');
          clock.textContent = (row.at/1000).toFixed(3).replace(/0$/, '')+' 秒';
          btn.appendChild(clock);
          btn.onclick = () => {
            video.pause(); video.currentTime = row.at/1000;
            selected = row;
            for (const el of points.children) el.setAttribute('aria-pressed',String(btn === el));
          };
          points.appendChild(btn);
        }
        pages.hidden = rows.length <= size;
        pages.querySelector('span').textContent = (first/size+1)+' / '+Math.ceil(rows.length/size);
        document.getElementById('prev').disabled = first === 0;
        document.getElementById('next').disabled = first+size >= rows.length;
      }
      document.getElementById('prev').onclick = () => { first -= size; paint(); };
      document.getElementById('next').onclick = () => { first += size; paint(); };
      paint();
    }

    if (evidencePanel && (EVIDENCE.length || EDIT_DECISIONS.length)) {
      const items = [
        ...EDIT_DECISIONS.map((d) => ({
          label: (d.clipId || 'clip') + ' · ' + ((d.startMs || 0) / 1000).toFixed(2) + 's–' + ((d.endMs || 0) / 1000).toFixed(2) + 's',
          text: d.reason || 'Adopted clip',
          timeMs: d.startMs || 0,
        })),
        ...EVIDENCE.map((e) => ({
          label: (e.observationId || 'obs') + ' · ' + ((e.timeMs || 0) / 1000).toFixed(2) + 's' + (e.status === 'needs-visual-confirmation' ? ' [Pending]' : ''),
          text: e.reason || e.status || 'Observation',
          timeMs: e.timeMs || 0,
        })),
      ];
      evidencePanel.innerHTML = items.map((it) =>
        '<div class="note-item" data-jump="' + it.timeMs + '"><div class="note-meta"><span>' + it.label + '</span></div><div>' + it.text + '</div></div>'
      ).join('');
      evidencePanel.addEventListener('click', (ev) => {
        const card = ev.target.closest('[data-jump]');
        if (!card) return;
        video.currentTime = Number(card.getAttribute('data-jump')) / 1000;
        video.pause();
      });
    }
    const notes = [];
    let dragStart = null;
    let draftBox = null;

    function segmentAt(tMs) {
      return SEGMENTS.find((s) => tMs >= s.startMs && tMs < s.endMs) || SEGMENTS[0] || { id: 'seg_01' };
    }
    function syncSize() {
      const rect = canvas.getBoundingClientRect();
      if (rect.width && rect.height && (canvas.width !== Math.round(rect.width) || canvas.height !== Math.round(rect.height))) {
        canvas.width = Math.round(rect.width);
        canvas.height = Math.round(rect.height);
      }
      drawBoxes();
    }
    function drawBoxes() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const tMs = Math.round((video.currentTime || 0) * 1000);
      for (const n of notes) {
        if (Math.abs(n.tMs - tMs) <= 450 && n.bbox) {
          ctx.strokeStyle = '#d97757';
          ctx.lineWidth = 2.5;
          ctx.strokeRect(n.bbox.nx * canvas.width, n.bbox.ny * canvas.height, n.bbox.nw * canvas.width, n.bbox.nh * canvas.height);
        }
      }
      if (draftBox) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(draftBox.nx * canvas.width, draftBox.ny * canvas.height, draftBox.nw * canvas.width, draftBox.nh * canvas.height);
        ctx.setLineDash([]);
      }
    }
    function renderNotes() {
      notesList.innerHTML = '';
      notes.forEach((n, idx) => {
        const card = document.createElement('div');
        card.className = 'note-item';
        card.innerHTML = '<div class="note-meta"><span>#' + (idx + 1) + ' ' + n.segmentId + ' @ ' + (n.tMs / 1000).toFixed(2) + 's</span><span>bbox</span></div><div>' + n.note.replace(/</g, '&lt;') + '</div>';
        card.onclick = () => { video.currentTime = n.tMs / 1000; video.pause(); };
        notesList.appendChild(card);
      });
      drawBoxes();
    }
    playBtn.onclick = () => {
      if (video.paused) { video.play(); playBtn.textContent = timing ? '暂停' : 'Pause'; }
      else { video.pause(); playBtn.textContent = timing ? '播放' : 'Play'; }
    };
    video.onloadedmetadata = () => {
      if (timing && video.videoWidth && video.videoHeight) {
        video.parentElement.style.aspectRatio = video.videoWidth + '/' + video.videoHeight;
        syncSize();
      }
      video.ontimeupdate();
    };
    video.ontimeupdate = () => {
      const d = video.duration || 0;
      scrubber.value = d > 0 ? Math.round((video.currentTime / d) * 1000) : 0;
      timeLabel.textContent = video.currentTime.toFixed(2) + 's / ' + d.toFixed(2) + 's';
      drawBoxes();
    };
    if (video.readyState >= 1) video.onloadedmetadata();
    video.onpause = () => { playBtn.textContent = timing ? '播放' : 'Play'; };
    scrubber.oninput = () => {
      if (video.duration) video.currentTime = (Number(scrubber.value) / 1000) * video.duration;
    };
    canvas.addEventListener('pointerdown', (e) => {
      video.pause();
      const r = canvas.getBoundingClientRect();
      dragStart = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
      draftBox = { nx: dragStart.x, ny: dragStart.y, nw: 0, nh: 0 };
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragStart) return;
      const r = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      draftBox = {
        nx: Number(Math.min(dragStart.x, x).toFixed(4)),
        ny: Number(Math.min(dragStart.y, y).toFixed(4)),
        nw: Number(Math.abs(x - dragStart.x).toFixed(4)),
        nh: Number(Math.abs(y - dragStart.y).toFixed(4)),
      };
      drawBoxes();
    });
    window.addEventListener('pointerup', () => {
      if (!dragStart) return;
      dragStart = null;
      const box = draftBox && draftBox.nw > 0.01 && draftBox.nh > 0.01 ? draftBox : { nx: 0.25, ny: 0.25, nw: 0.5, nh: 0.3 };
      draftBox = null;
      const note = window.prompt(timing ? '在 '+video.currentTime.toFixed(2)+' 秒处想改什么？' :
        'Revision note at ' + video.currentTime.toFixed(2) + 's:');
      if (note && note.trim()) {
        const tMs = Math.round(video.currentTime * 1000);
        notes.push({ tMs, segmentId: timing ? 'movie' : segmentAt(tMs).id, bbox: box, note: note.trim() });
        renderNotes();
      } else {
        drawBoxes();
      }
    });
    copyBtn.onclick = async () => {
      const label = copyBtn.textContent;
      const brief = timing ? JSON.stringify({videoSha256:digest, clock:'output-ms',notes}) : '# ClickMotion Revision Brief\\n\\n\`\`\`json\\n' + JSON.stringify(notes, null, 2) + '\\n\`\`\`\\n';
      try {
        await navigator.clipboard.writeText(brief);
        copyBtn.disabled = true;
        copyBtn.textContent = timing ? '已复制' : 'Copied Brief';
        setTimeout(() => { copyBtn.disabled = false; copyBtn.textContent = label; }, 1400);
      } catch {
        window.prompt(timing ? '请手动复制修改批注' : 'Copy the revision brief', brief);
      }
    };
    window.addEventListener('resize', syncSize);
    window.__CLICKMOTION_REVIEW__ = { notes, addNote: (n) => { notes.push(n); renderNotes(); } };
    syncSize();
  </script>
</body>
</html>
`;
  fs.writeFileSync(absOut, html, {encoding:'utf8',flag:timing ? 'wx' : 'w'});
  return absOut;
}
