import fs from 'node:fs';
import { chromium } from 'playwright';

const BROWSER_CANDIDATES = process.platform === 'win32'
  ? [
      { kind: 'edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
      { kind: 'edge', path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' },
      { kind: 'chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
      { kind: 'chrome', path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
    ]
  : process.platform === 'darwin'
    ? [
        { kind: 'chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
        { kind: 'edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      ]
    : [
        { kind: 'chrome', path: '/usr/bin/google-chrome' },
        { kind: 'chromium', path: '/usr/bin/chromium' },
        { kind: 'chromium', path: '/usr/bin/chromium-browser' },
        { kind: 'edge', path: '/usr/bin/microsoft-edge' },
      ];

export function detectBrowserInfo() {
  const envPath = process.env.CLICKVIDEO_CHROMIUM_PATH || process.env.CHROMIUM_PATH;
  if (envPath && fs.existsSync(envPath)) {
    return { available: true, kind: 'env', path: envPath };
  }
  try {
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) {
      return { available: true, kind: 'playwright-chromium', path: pwPath };
    }
  } catch {
    // Fallback to OS browser candidates
  }
  for (const candidate of BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate.path)) {
      return { available: true, kind: candidate.kind, path: candidate.path };
    }
  }
  return { available: false, kind: null, path: null };
}

export function isGpuRenderEnabled() {
  return process.env.CLICKMOTION_GPU === '1' || process.env.CLICKVIDEO_GPU === '1';
}

export async function launchBrowser(options = {}) {
  // Let Playwright select its matching chrome-headless-shell for BeginFrameControl.
  const info = options.headlessShell ? null : detectBrowserInfo();
  if (info && (!info.available || !info.path)) {
    throw new Error('No Chromium/Edge/Chrome browser binary found for ClickMotion headless stage rendering.');
  }
  const gpu = options.gpu ?? isGpuRenderEnabled();
  const baseArgs = [
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-dev-shm-usage',
    '--autoplay-policy=no-user-gesture-required',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
  ];
  const gpuArgs = gpu
    ? ['--use-gl=angle', '--enable-webgl']
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'];

  return chromium.launch({
    executablePath: info?.path,
    headless: options.headless ?? true,
    args: [...baseArgs, ...gpuArgs, ...(options.args || [])],
  });
}
