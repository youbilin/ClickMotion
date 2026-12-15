const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const el = {
  capsule: document.getElementById('capsule'),
  dragGrip: document.getElementById('drag-grip'),
  timerLabel: document.getElementById('timer-label'),
  camera: document.getElementById('camera-status'),
  pauseBtn: document.getElementById('pause-btn'),
  pauseLabel: document.getElementById('pause-label'),
  retakeBtn: document.getElementById('retake-btn'),
  retakeLabel: document.getElementById('retake-label'),
  stopBtn: document.getElementById('stop-btn'),
  stopLabel: document.getElementById('stop-label'),
};

let lang = /^zh\b/i.test(navigator.language || '') ? 'zh' : 'en';
let paused = false;
let elapsedSec = 0;
let camera = 'off';

function formatElapsed(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function render() {
  const labels = lang === 'zh'
    ? { starting: '摄像头准备中', on: '出镜', failed: '摄像头不可用' }
    : { starting: 'Camera…', on: 'Camera', failed: 'Camera off' };
  el.camera.hidden = !labels[camera];
  el.camera.textContent = labels[camera] || '';
  el.camera.classList.toggle('failed', camera === 'failed');
  el.timerLabel.textContent = formatElapsed(elapsedSec);
  el.capsule.classList.toggle('is-paused', paused);
  el.pauseLabel.textContent = paused
    ? (lang === 'zh' ? '继续' : 'Resume')
    : (lang === 'zh' ? '暂停' : 'Pause');
  el.retakeLabel.textContent = lang === 'zh' ? '重录本段' : 'Retake';
  el.stopLabel.textContent = lang === 'zh' ? '停止' : 'Stop';
}

el.dragGrip.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  invoke?.('capture_start_hud_drag').catch(() => {});
});

el.pauseBtn.addEventListener('click', async () => {
  const res = await invoke?.(paused ? 'capture_resume' : 'capture_pause').catch(() => null);
  if (res?.ok && res.snapshot) {
    paused = Boolean(res.snapshot.paused);
    elapsedSec = Number(res.snapshot.elapsedSec) || elapsedSec;
    render();
  }
});

el.retakeBtn.addEventListener('click', async () => {
  elapsedSec = 0;
  paused = false;
  render();
  await invoke?.('capture_retake').catch(() => {});
});

el.stopBtn.addEventListener('click', () => {
  invoke?.('capture_stop').catch(() => {});
});

async function boot() {
  await listen?.('clickcapture://camera-status', ({ payload }) => {
    camera = payload;
    render();
  });
  const [cfgRes, statusRes] = await Promise.all([
    invoke?.('capture_get_config').catch(() => null),
    invoke?.('capture_get_status').catch(() => null),
  ]);
  if (cfgRes?.ok && (cfgRes.config?.lang === 'en' || cfgRes.config?.lang === 'zh')) {
    lang = cfgRes.config.lang;
  }
  if (statusRes?.ok && statusRes.snapshot) {
    camera = statusRes.snapshot.camera;
    paused = Boolean(statusRes.snapshot.paused);
    elapsedSec = Number(statusRes.snapshot.elapsedSec) || 0;
  }
  render();

  listen?.('capture_tick', () => {});
  listen?.('clickcapture://recording-tick', (event) => {
    const sec = Number(event?.payload?.elapsedSec);
    if (Number.isFinite(sec)) {
      elapsedSec = sec;
      render();
    }
  });
  listen?.('clickcapture://recording-status', (event) => {
    const snap = event?.payload || {};
    camera = snap.camera;
    paused = Boolean(snap.paused);
    if (Number.isFinite(Number(snap.elapsedSec))) elapsedSec = Number(snap.elapsedSec);
    render();
  });
}

boot();
