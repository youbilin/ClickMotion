const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const el = {
  dragHandle: document.getElementById('drag-handle'),
  shotBadge: document.getElementById('shot-badge'),
  appHint: document.getElementById('app-hint'),
  closeBtn: document.getElementById('close-btn'),
  shotTitle: document.getElementById('shot-title'),
  stepsList: document.getElementById('steps-list'),
  endState: document.getElementById('end-state'),
  teleprompterText: document.getElementById('teleprompter-text'),
};

function applyPayload(p) {
  if (!p) return;
  if (p.shotTotal > 0) {
    el.shotBadge.textContent = `镜头 ${p.shotIndex + 1} / ${p.shotTotal} · ${p.projectTitle || '采录单'} · 录屏不可见`;
  } else {
    el.shotBadge.textContent = '隐身提词 · 录屏不可见';
  }
  el.appHint.hidden = !p.appHint;
  el.appHint.textContent = p.appHint || '';
  el.shotTitle.textContent = p.title || '独立录屏中';

  el.stepsList.innerHTML = '';
  if (Array.isArray(p.steps) && p.steps.length > 0) {
    el.stepsList.hidden = false;
    for (const step of p.steps.slice(0, 4)) {
      const li = document.createElement('li');
      li.textContent = step;
      el.stepsList.appendChild(li);
    }
  } else {
    el.stepsList.hidden = true;
  }

  el.endState.hidden = !p.expectedEndState;
  el.endState.textContent = p.expectedEndState ? `完成标志：${p.expectedEndState}` : '';

  el.teleprompterText.hidden = !p.teleprompter;
  el.teleprompterText.textContent = p.teleprompter || '';
}

el.dragHandle.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  invoke?.('capture_start_teleprompter_drag').catch(() => {});
});
el.closeBtn.addEventListener('click', () => {
  invoke?.('capture_teleprompter_hide').catch(() => {});
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') invoke?.('capture_teleprompter_hide').catch(() => {});
});

async function boot() {
  const res = await invoke?.('capture_teleprompter_state').catch(() => null);
  if (res?.ok && res.payload) applyPayload(res.payload);
  listen?.('clickcapture://teleprompter-update', (event) => applyPayload(event?.payload));
}

boot();
