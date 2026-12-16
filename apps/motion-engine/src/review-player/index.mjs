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
<html lang="en">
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
  </style>
</head>
<body>
  <div class="player-col">
    <div class="stage-wrap">
      <video id="video" src="${escapeHtml(videoFile)}" preload="metadata" playsinline></video>
      <canvas id="overlay"></canvas>
    </div>
    <div class="controls">
      <button id="playBtn">Play</button>
      <input id="scrubber" type="range" min="0" max="1000" value="0" />
      <span id="timeLabel" class="time">0.00s / 0.00s</span>
    </div>
  </div>
  <aside class="side-col">
    <h2>Revision Notes (${escapeHtml(title)})</h2>
    <p class="hint">Drag any box directly on the video frame to pin a timestamped visual note, then copy the structured brief for AI revision.</p>
    <div id="notesList" class="notes-list"></div>
    ${evidenceMeta.length || decisionsMeta.length ? '<div id="evidencePanel" class="notes-list" aria-label="Evidence and Cut Decisions"></div>' : ''}
    <button id="copyBtn" class="copy-btn">Copy Revision Brief</button>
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
      if (video.paused) { video.play(); playBtn.textContent = 'Pause'; }
      else { video.pause(); playBtn.textContent = 'Play'; }
    };
    video.ontimeupdate = () => {
      const d = video.duration || 0;
      scrubber.value = d > 0 ? Math.round((video.currentTime / d) * 1000) : 0;
      timeLabel.textContent = video.currentTime.toFixed(2) + 's / ' + d.toFixed(2) + 's';
      drawBoxes();
    };
    video.onpause = () => { playBtn.textContent = 'Play'; };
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
      const note = window.prompt('Revision note at ' + video.currentTime.toFixed(2) + 's:');
      if (note && note.trim()) {
        const tMs = Math.round(video.currentTime * 1000);
        notes.push({ tMs, segmentId: segmentAt(tMs).id, bbox: box, note: note.trim() });
        renderNotes();
      } else {
        drawBoxes();
      }
    });
    copyBtn.onclick = async () => {
      const brief = '# ClickMotion Revision Brief\\n\\n\`\`\`json\\n' + JSON.stringify(notes, null, 2) + '\\n\`\`\`\\n';
      if (navigator.clipboard) await navigator.clipboard.writeText(brief);
      copyBtn.textContent = 'Copied Brief';
      setTimeout(() => { copyBtn.textContent = 'Copy Revision Brief'; }, 1400);
    };
    window.addEventListener('resize', syncSize);
    window.__CLICKMOTION_REVIEW__ = { notes, addNote: (n) => { notes.push(n); renderNotes(); } };
    syncSize();
  </script>
</body>
</html>
`;
  fs.writeFileSync(absOut, html, 'utf8');
  return absOut;
}
