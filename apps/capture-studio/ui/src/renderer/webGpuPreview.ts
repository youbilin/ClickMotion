import type { CvcapReaderHandle, FrameUpdate } from '../types';
import shader from './preview.wgsl?raw';

// lib.dom has the WebGPU interfaces but omits these runtime flag namespaces.
declare const GPUTextureUsage: { COPY_DST: number; TEXTURE_BINDING: number; COPY_SRC: number; RENDER_ATTACHMENT: number };
declare const GPUBufferUsage: { COPY_DST: number; UNIFORM: number; MAP_READ: number };
declare const GPUMapMode: { READ: number };

interface PreviewLayout {
  width: number;
  height: number;
  rect: [number, number, number, number];
  crop: [number, number, number, number];
  radius: number;
  shadow: number;
  ripple: [number, number, number, number];
}

// A working adapter can still return transparent pixels on canvas interop.
// Check once per device before relying on drawImage for the actual preview.
function canComposite(device: GPUDevice, context: GPUCanvasContext, canvas: HTMLCanvasElement) {
  const encoder = device.createCommandEncoder();
  encoder.beginRenderPass({ colorAttachments: [{
    view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
    clearValue: [0, 1, 0, 1],
  }] }).end();
  device.queue.submit([encoder.finish()]);
  const probe = document.createElement('canvas');
  probe.width = probe.height = 1;
  const ctx = probe.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return r === 0 && g === 255 && b === 0 && a === 255;
}

// Only used when the GPU canvas cannot be sampled by Canvas2D. Read the
// composited preview at output resolution, never the 4K source texture.
function createReadback(device: GPUDevice, width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(width, height);
  const bytesPerRow = Math.ceil(width * 4 / 256) * 256;
  const target = device.createTexture({
    size: [width, height], format: 'rgba8unorm',
    usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const buffer = device.createBuffer({
    size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  return {
    target,
    async present(encoder: GPUCommandEncoder) {
      encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height]);
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      try {
        const src = new Uint8Array(buffer.getMappedRange());
        if (bytesPerRow === width * 4) image.data.set(src);
        else for (let row = 0; row < height; row++) {
          const offset = row * bytesPerRow;
          image.data.set(src.subarray(offset, offset + width * 4), row * width * 4);
        }
      } finally {
        buffer.unmap();
      }
      ctx.putImageData(image, 0, 0);
      return canvas;
    },
    dispose() {
      target.destroy();
      buffer.destroy();
    },
  };
}

async function createSurface(device: GPUDevice, width: number, height: number, layout: PreviewLayout) {
  if (Math.max(width, height) > device.limits.maxTextureDimension2D) {
    throw new Error('Preview exceeds the WebGPU texture size limit.');
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
  if (!context) throw new Error('WebGPU canvas unavailable.');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const preferred = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format: preferred, alphaMode: 'premultiplied' });
  const direct = canComposite(device, context, canvas);
  let readback: ReturnType<typeof createReadback> | undefined;
  const format = direct ? preferred : 'rgba8unorm';
  const module = device.createShaderModule({ code: shader });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'vertex' },
    fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
  });
  const texture = device.createTexture({
    size: [width, height], format: 'rgba8unorm',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
  });
  const params = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: texture.createView() },
      { binding: 1, resource: device.createSampler({ minFilter: 'linear', magFilter: 'linear' }) },
      { binding: 2, resource: { buffer: params } },
    ],
  });

  return {
    frameIndex: null as number | null,
    draw(update: FrameUpdate, layout: PreviewLayout) {
      if (direct) {
        if (canvas.width !== layout.width) canvas.width = layout.width;
        if (canvas.height !== layout.height) canvas.height = layout.height;
      } else if (readback?.target.width !== layout.width || readback.target.height !== layout.height) {
        readback?.dispose();
        readback = createReadback(device, layout.width, layout.height);
      }
      for (const { x, y, w, h, offset } of update.regions) {
        device.queue.writeTexture({ texture, origin: [x, y] }, update.data,
          { offset, bytesPerRow: w * 4 }, [w, h]);
      }
      const [cx, cy, scale, progress] = layout.ripple;
      device.queue.writeBuffer(params, 0, new Float32Array([
        ...layout.rect, ...layout.crop, layout.radius, layout.shadow, scale, progress, cx, cy, direct ? 0 : 1, 0,
      ]));
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: (readback?.target ?? context.getCurrentTexture()).createView(), loadOp: 'clear', storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
      this.frameIndex = update.frameIndex;
      if (readback) return readback.present(encoder);
      device.queue.submit([encoder.finish()]);
      return canvas;
    },
    dispose() {
      context.unconfigure();
      readback?.dispose();
      texture.destroy();
      params.destroy();
    },
  };
}

// Workbench serializes seeks. Only the surface that owns the texture knows
// which frame survived cancellation, a redaction or device loss.
export class WebGpuPreview {
  private device?: GPUDevice;
  private surface?: Awaited<ReturnType<typeof createSurface>>;
  private disabled = false;
  private retried = false;
  closed = false;

  constructor(private reader: CvcapReaderHandle) {}

  private reset() {
    this.surface?.dispose();
    this.surface = undefined;
    this.device?.destroy();
    this.device = undefined;
  }

  private disable(error: unknown) {
    this.disabled = true;
    this.reset();
    console.warn('Using Canvas2D preview', error);
  }

  private async initialize(layout: PreviewLayout) {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter || this.closed) {
      this.disabled = true;
      return;
    }
    const device = await adapter.requestDevice();
    if (this.closed) return device.destroy();
    this.device = device;
    void device.lost.then(() => {
      if (this.device !== device) return;
      this.reset();
      this.disabled = this.retried;
      this.retried = true;
    });
    device.onuncapturederror = (event) => {
      if (this.device === device) this.disable(event.error);
    };
    const { width, height } = this.reader.manifest.video;
    const surface = await createSurface(device, width, height, layout);
    if (this.device !== device) surface.dispose();
    else this.surface = surface;
  }

  async render(timeMs: number, layout: PreviewLayout) {
    if (this.disabled || this.closed || !navigator.gpu) return null;
    if (!this.surface) {
      try {
        await this.initialize(layout);
      } catch (error) {
        this.disable(error);
        return null;
      }
    }
    const surface = this.surface;
    if (!surface) return null;
    // Decode errors must remain visible to the caller, unlike GPU failures.
    const update = await this.reader.getFrameUpdateAt(timeMs, surface.frameIndex);
    try {
      if (this.surface !== surface) return null;
      return await surface.draw(update, layout);
    } catch (error) {
      if (this.surface === surface) this.disable(error);
      return null;
    } finally {
      update.release();
    }
  }

  close() {
    this.closed = true;
    this.reset();
  }
}
