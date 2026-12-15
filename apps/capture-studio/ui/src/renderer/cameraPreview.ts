import type { EditRecipe } from '../types';

// One paused decoder per workbench. Advance it on the same source timeline
// as the CVF reader, never on the HTML player's wall clock.
export class CameraPreview {
  private video?: HTMLVideoElement;
  private frame = -1;
  private cancel?: () => void;
  private failed = false;
  private closed = false;

  constructor(private readonly url: string | null, private readonly notify: (message: string) => void) {}

  private async waitFor(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', start: () => void) {
    return new Promise<void>((resolve, reject) => {
      const finish = (ok: boolean) => {
        clearTimeout(timeout);
        video.removeEventListener(event, done);
        video.removeEventListener('error', fail);
        this.cancel = undefined;
        if (ok) resolve();
        else reject(new Error('Camera frame unavailable'));
      };
      const done = () => finish(true);
      const fail = () => finish(false);
      const timeout = setTimeout(fail, 4000);
      this.cancel = fail;
      video.addEventListener(event, done);
      video.addEventListener('error', fail);
      try { start(); } catch { fail(); }
    });
  }

  async at(pip: EditRecipe['cameraPip'], ms: number): Promise<HTMLVideoElement | null> {
    if (this.closed) return null;
    if (pip?.enabled !== true) {
      this.release();
      this.failed = false;
      this.notify('');
      return null;
    }
    if (pip.backgroundRemoval != null && pip.backgroundRemoval !== 'none') {
      this.release();
      this.notify('当前无法移除背景，已隐藏出镜画面');
      return null;
    }
    const url = this.url;
    if (!url || this.failed) {
      this.notify('摄像头轨无法读取，仅预览录屏');
      return null;
    }
    try {
      const video = this.video ??= document.createElement('video');
      if (!video.src) {
        video.muted = true;
        video.crossOrigin = 'anonymous';
        await this.waitFor(video, 'loadeddata', () => { video.src = url; });
      }
      if (this.closed) return null;
      this.notify('');
      // Match gpu/pip.rs when the source clock rounds 33.33 ms down to 33 ms.
      const frame = Math.floor((ms * 30 + 15) / 1000);
      if (frame / 30 >= video.duration) return null;
      if (this.frame !== frame) {
        const target = Math.min((frame + 0.5) / 30, video.duration - 0.0001);
        if (target > 0 && video.currentTime !== target) {
          await this.waitFor(video, 'seeked', () => { video.currentTime = target; });
        }
        this.frame = frame;
      }
      if (this.closed || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
      return video;
    } catch {
      this.failed = true;
      this.release();
      if (!this.closed) this.notify('摄像头轨无法读取，仅预览录屏');
      return null;
    }
  }

  private release() {
    this.cancel?.();
    if (!this.video) return;
    this.video.removeAttribute('src');
    this.video.load();
    this.video = undefined;
    this.frame = -1;
  }

  close() {
    this.closed = true;
    this.release();
  }
}
