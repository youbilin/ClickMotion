import { isGpuRenderEnabled, launchBrowser } from './browser.mjs';

const BEGIN_FRAME_ARGS = [
  '--deterministic-mode',
  '--enable-begin-frame-control',
  '--disable-new-content-rendering-timeout',
  '--run-all-compositor-stages-before-draw',
];
const WARMUP_TICKS = 4;

export class FrameDriverError extends Error {}

export async function launchFrameBrowser(driver) {
  if (driver === 'seek') return launchBrowser();
  try {
    // Keep software renders on the CPU compositor. SwiftShader compositing
    // can round text blends differently depending on a worker's earlier shots.
    const args = isGpuRenderEnabled() ? BEGIN_FRAME_ARGS : [...BEGIN_FRAME_ARGS, '--disable-gpu-compositing'];
    return await launchBrowser({ headlessShell: true, args });
  } catch (cause) {
    throw new FrameDriverError('Unable to launch Playwright Chrome Headless Shell. ' + cause.message, { cause });
  }
}

// Retry the render plan, including cache lookups, so an export never mixes drivers.
export async function withFrameDriver(requested, render, signal) {
  if (!['auto', 'cdp', 'seek'].includes(requested)) {
    throw new Error('CLICKMOTION_FRAME_DRIVER must be auto, cdp or seek.');
  }
  signal?.throwIfAborted();
  try {
    return await render(requested === 'auto' ? 'cdp' : requested);
  } catch (error) {
    signal?.throwIfAborted();
    if (requested !== 'auto' || !(error instanceof FrameDriverError)) throw error;
    return { ...await render('seek'), frameDriverFallback: error.message.split('\n')[0] };
  }
}

// Each worker owns one page for successive shots.
export class PlaywrightSeekDriver {
  constructor(browser) {
    this.browser = browser;
  }

  async init(stageUrl, timeline, viewport) {
    if (!this.page) {
      this.page = await this.browser.newPage({ viewport, deviceScaleFactor: 1 });
      await this.page.goto(stageUrl, { waitUntil: 'load' });
      // A controlled compositor does not tick requestAnimationFrame while idle.
      await this.page.waitForFunction(() => window.__CLICKMOTION_READY__, null, { polling: 25 });
      await this.prepare(timeline.fps);
    }
    await this.page.evaluate((tl) => window.__CLICKMOTION_STAGE__.init(tl), timeline);
  }

  async prepare() {}

  async captureFrameAt(timeMs, options) {
    await this.page.evaluate(async (ms) => {
      await window.__CLICKMOTION_STAGE__.seek(ms);
      // Discover fonts used by the new pose before waiting for them.
      void document.body.offsetHeight;
      await document.fonts.ready;
    }, Math.round(timeMs));
    return this.capture(timeMs, options);
  }

  capture(_timeMs, { format, quality }) {
    return this.page.screenshot({ type: format, quality, animations: 'disabled' });
  }

  async close() {
    await this.page?.close();
    this.page = null;
  }
}

export class CdpBeginFrameDriver extends PlaywrightSeekDriver {
  async prepare(fps) {
    this.interval = 1000 / fps;
    try {
      this.session = await this.page.context().newCDPSession(this.page);
    } catch (cause) {
      throw new FrameDriverError('Cannot attach to the stage compositor. ' + cause.message, { cause });
    }
    // Require an actual surface before starting FFmpeg. Initialization can take
    // several compositor ticks, none of which belong to the output timeline.
    for (let tick = 1; tick <= WARMUP_TICKS; tick++) {
      const frame = await this.beginFrame(tick * this.interval, { format: 'jpeg', quality: 10 });
      if (frame.screenshotData) return;
    }
    throw new FrameDriverError('CDP beginFrame did not initialize a screenshot surface.');
  }

  async beginFrame(frameTimeTicks, screenshot) {
    let timer;
    try {
      return await Promise.race([
        this.session.send('HeadlessExperimental.beginFrame', {
          frameTimeTicks, interval: this.interval, screenshot,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Timed out waiting for the compositor.')), 15000);
        }),
      ]);
    } catch (cause) {
      throw new FrameDriverError('CDP beginFrame failed. ' + cause.message, { cause });
    } finally {
      clearTimeout(timer);
    }
  }

  async capture(timeMs, screenshot) {
    // Preserve the fractional global clock, independent of the worker's first shot.
    const { screenshotData } = await this.beginFrame(timeMs + (WARMUP_TICKS + 1) * this.interval, screenshot);
    if (!screenshotData) throw new FrameDriverError(`CDP beginFrame returned no screenshot at ${timeMs} ms.`);
    return Buffer.from(screenshotData, 'base64');
  }
}
