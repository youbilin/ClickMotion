import {
  CODEC_QOI,
  CVCAP_SCHEMA,
  defaultEditRecipe,
  encodeCvfHeader,
  encodeDeltaChunk,
  encodeIndexRecord,
  encodeKeyframeChunk,
  encodeQoi,
  FRAME_DELTA_TILES,
  FRAME_KEYFRAME,
  openCvcapFromBaseUrl,
  openCvcapFromBlob,
  openCvcapFromBuffers,
  validateShotlist,
} from '@clickvideo/cvcap';
import { planSmartZooms } from './renderer/smart-zoom.js';
import type {
  AsrProgress,
  ModelId,
  ModelMirror,
  SpeechModel,
  Transcript,
  CaptureScope,
  CaptureResolution,
  CvcapManifest,
  CvcapReaderHandle,
  EditRecipe,
  LoadedShotlist,
  OpenedPackage,
  RecentCaptureItem,
  ShotlistDoc,
  ZoomEntry,
} from './types';

declare global {
  interface Window {
    __TAURI__?: {
      core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<any> };
      event: { listen: (name: string, cb: (ev: { payload: any }) => void) => Promise<() => void> };
    };
  }
}

export function isTauriRuntime(): boolean {
  return Boolean(window.__TAURI__?.core?.invoke);
}

async function tauriInvoke(cmd: string, args?: Record<string, unknown>): Promise<any> {
  if (!window.__TAURI__?.core?.invoke) {
    throw new Error(`Tauri command "${cmd}" unavailable in standalone browser mode`);
  }
  return window.__TAURI__.core.invoke(cmd, args);
}

export async function pingStudio(): Promise<{ config: any; initialShotlist: string | null }> {
  if (!isTauriRuntime()) {
    return { config: { workspaceDir: 'Browser Demo', recordShortcut: 'Alt+Shift+R', lang: 'zh' }, initialShotlist: null };
  }
  const res = await tauriInvoke('capture_ping');
  return { config: res?.config || {}, initialShotlist: res?.initialShotlist || null };
}

export async function listRecentCaptures(): Promise<RecentCaptureItem[]> {
  if (!isTauriRuntime()) return [];
  const res = await tauriInvoke('capture_list_recent');
  return Array.isArray(res?.items) ? res.items : [];
}

export async function openSelectorForRecording(opts: {
  mode: CaptureScope;
  resolution: CaptureResolution;
  mic: boolean;
  systemAudio: boolean;
  camera?: boolean;
  shotId?: string | null;
}) {
  if (!isTauriRuntime()) {
    throw new Error('桌面实时录屏需在 ClickCapture 桌面端运行；浏览器预览可点击「打开示例录屏」或导入 .cvcap 文件夹。');
  }
  return tauriInvoke('capture_open_selector', {
    mode: opts.mode,
    resolution: opts.resolution,
    mic: opts.mic,
    systemAudio: opts.systemAudio,
    camera: opts.camera ?? false,
    shotId: opts.shotId || null,
  });
}

export async function showShotGuideOverlay(payload: {
  projectTitle: string;
  shotIndex: number;
  shotTotal: number;
  shotId: string;
  title: string;
  appHint: string;
  steps: string[];
  expectedEndState: string;
  teleprompter: string;
}) {
  if (!isTauriRuntime()) return;
  await tauriInvoke('capture_teleprompter_show', { payload });
}

function openDesktopReader(res: { baseUrl: string; packageDir: string }): Promise<CvcapReaderHandle> {
  return openCvcapFromBaseUrl(res.baseUrl, {
    readNativeFrame: (ms: number) => tauriInvoke('capture_read_ffv1_frame', { packageDir: res.packageDir, ms }),
  });
}

export async function openPackageByDir(packageDir: string, baseUrl?: string): Promise<OpenedPackage> {
  if (isTauriRuntime()) {
    const res = baseUrl
      ? { ok: true, baseUrl, packageDir, packageId: packageDir.split(/[\\/]/).pop() || 'cap' }
      : await tauriInvoke('capture_open_package', { packageDir });
    if (!res?.ok) throw new Error(res?.message || 'Failed to open .cvcap package');
    const reader = await openDesktopReader(res);
    return {
      packageId: res.packageId,
      packageDir: res.packageDir,
      baseUrl: res.baseUrl,
      reader,
    };
  }
  throw new Error('Cannot open local path directly in browser sandbox');
}

export async function pickCvcapFolder(): Promise<OpenedPackage | null> {
  if (isTauriRuntime()) {
    const res = await tauriInvoke('capture_pick_cvcap_dir');
    if (res?.cancelled) return null;
    if (!res?.ok) throw new Error(res?.message || 'Failed to open .cvcap');
    const reader = await openDesktopReader(res);
    return {
      packageId: res.packageId,
      packageDir: res.packageDir,
      baseUrl: res.baseUrl,
      reader,
    };
  }
  return null;
}

export async function openCvcapFromFileList(files: FileList): Promise<OpenedPackage> {
  const byRel = new Map<string, File>();
  let pkgName = 'imported.cvcap';
  for (const f of Array.from(files)) {
    const rel = f.webkitRelativePath || f.name;
    const parts = rel.split('/');
    if (parts.length > 1) {
      pkgName = parts[0];
      byRel.set(parts.slice(1).join('/'), f);
    } else {
      byRel.set(rel, f);
    }
  }
  const manifestFile = byRel.get('manifest.json');
  if (!manifestFile) throw new Error('所选文件夹缺少 manifest.json');
  const manifest = JSON.parse(await manifestFile.text()) as CvcapManifest;
  const idxFile = byRel.get(manifest.tracks.framesIndex || 'screen/frames.idx');
  const cvfFile = byRel.get(manifest.tracks.screenStream || 'screen/screen.cvf');
  if (!idxFile || !cvfFile) throw new Error('所选 .cvcap 缺少 screen/frames.idx 或 screen.cvf');

  const cursorFile = manifest.tracks.cursor ? byRel.get(manifest.tracks.cursor) : null;
  const eventsFile = manifest.tracks.events ? byRel.get(manifest.tracks.events) : null;
  const editFile = manifest.tracks.edit ? byRel.get(manifest.tracks.edit) : null;

  const cameraFile = manifest.tracks.camera && byRel.get(manifest.tracks.camera);
  const camera = cameraFile ? URL.createObjectURL(cameraFile) : null;
  try {
    const reader = await openCvcapFromBlob({
      manifest,
      framesIdx: new Uint8Array(await idxFile.arrayBuffer()),
      screenCvf: cvfFile,
      cursorJsonl: cursorFile ? await cursorFile.text() : '',
      eventsJsonl: eventsFile ? await eventsFile.text() : '',
      editJson: editFile ? await editFile.text() : null,
      mediaUrls: { camera },
    }) as unknown as CvcapReaderHandle;
    if (camera) {
      const close = reader.close.bind(reader);
      reader.close = async () => {
        URL.revokeObjectURL(camera);
        await close();
      };
    }
    return { packageId: manifest.id, packageDir: pkgName, reader };
  } catch (error) {
    if (camera) URL.revokeObjectURL(camera);
    throw error;
  }
}

export async function saveEditRecipe(pkg: OpenedPackage, recipe: EditRecipe): Promise<void> {
  // Keep the in-memory reader in sync. Only the desktop command writes edit.json.
  await pkg.reader.saveEditRecipe(recipe);
  if (isTauriRuntime() && pkg.packageDir) {
    const result = await tauriInvoke('capture_save_edit', { packageDir: pkg.packageDir, edit: recipe });
    if (!result?.ok) throw new Error(result?.message || '无法保存剪辑');
  }
}

export async function modelStatus(modelId: ModelId): Promise<{
  modelReady: boolean; activeModel: ModelId; downloadingProgress: number | null;
}> {
  return tauriInvoke('capture_asr_status', { modelId });
}

export async function downloadModel(modelId: ModelId, mirror: ModelMirror): Promise<void> {
  await tauriInvoke('capture_download_asr_model', { modelId, mirror });
}

export async function transcribeAudio(pkgPath: string, modelId: SpeechModel): Promise<Transcript> {
  return tauriInvoke('capture_transcribe_audio', { pkgPath, modelId });
}

export async function autoTrimSilences(pkgPath: string, minSilenceMs: number): Promise<EditRecipe> {
  return tauriInvoke('capture_auto_trim_silences', { pkgPath, minSilenceMs });
}

export async function listenToSpeech(onProgress: (progress: AsrProgress) => void) {
  return window.__TAURI__?.event.listen('clickcapture://asr-progress', ({ payload }) => onProgress(payload));
}

export async function reclusterZooms(pkg: OpenedPackage): Promise<ZoomEntry[]> {
  if (isTauriRuntime() && pkg.packageDir) {
    const res = await tauriInvoke('capture_recluster_zooms', { packageDir: pkg.packageDir });
    if (res?.ok && Array.isArray(res.zooms)) return res.zooms;
  }
  const events = await pkg.reader.getEvents();
  return planSmartZooms(events, pkg.reader.durationMs) as ZoomEntry[];
}

export async function loadShotlistByPath(path: string): Promise<LoadedShotlist> {
  const res = await tauriInvoke('capture_load_shotlist', { path });
  if (!res?.ok) throw new Error(res?.message || 'Failed to load shotlist.json');
  return res.loaded;
}

export async function pickShotlistFile(): Promise<LoadedShotlist | null> {
  if (isTauriRuntime()) {
    const res = await tauriInvoke('capture_pick_shotlist_file');
    if (res?.cancelled) return null;
    if (!res?.ok) throw new Error(res?.message || 'Invalid shotlist.json');
    return res.loaded;
  }
  return null;
}

export async function parseShotlistFromFile(file: File): Promise<LoadedShotlist> {
  const doc = JSON.parse(await file.text()) as ShotlistDoc;
  const check = validateShotlist(doc);
  if (!check.ok) throw new Error(check.errors.join('; '));
  return {
    filePath: file.name,
    resolvedOutputDir: doc.outputDir,
    shotlist: doc,
  };
}

export async function approveShot(shotlistPath: string, shotId: string, packageDir: string): Promise<LoadedShotlist> {
  if (isTauriRuntime()) {
    const res = await tauriInvoke('capture_approve_shot', { shotlistPath, shotId, packageDir });
    if (!res?.ok) throw new Error(res?.message || 'Failed to approve shot');
    return res.loaded;
  }
  throw new Error('Shotlist write-back requires desktop runtime');
}

export async function revertShot(shotlistPath: string, shotId: string): Promise<LoadedShotlist> {
  if (isTauriRuntime()) {
    const res = await tauriInvoke('capture_revert_shot', { shotlistPath, shotId });
    if (!res?.ok) throw new Error(res?.message || 'Failed to revert shot');
    return res.loaded;
  }
  throw new Error('Shotlist revert requires desktop runtime');
}

export async function rejectShot(packageDir: string): Promise<void> {
  if (isTauriRuntime() && packageDir) {
    await tauriInvoke('capture_reject_shot', { packageDir });
  }
}

export async function exportMp4(packageDir: string, resolution: '1080p' | '4k', fps: 30 | 60) {
  const res = await tauriInvoke('capture_export_mp4', { packageDir, resolution, fps });
  if (res?.cancelled) return null;
  if (!res?.ok) throw new Error(res?.message || 'Export MP4 failed');
  return res.path as string;
}

export async function exportGif(packageDir: string) {
  const res = await tauriInvoke('capture_export_gif', { packageDir });
  if (res?.cancelled) return null;
  if (!res?.ok) throw new Error(res?.message || 'Export GIF failed');
  return res.path as string;
}

export async function handoffCvcap(packageDir: string) {
  const res = await tauriInvoke('capture_handoff_cvcap', { packageDir });
  if (res?.cancelled) return null;
  if (!res?.ok) throw new Error(res?.message || 'Handoff .cvcap failed');
  return res.path as string;
}

export async function revealPath(path: string) {
  if (!isTauriRuntime()) return;
  await tauriInvoke('capture_reveal_path', { path });
}

/**
 * Generates an in-memory lossless `.cvcap` demo package via @clickvideo/cvcap browser SDK
 * so browser previews & UI verification work smoothly with zero external fixtures.
 */
export function createBrowserDemoPackage(): OpenedPackage {
  const width = 960;
  const height = 540;
  const header = encodeCvfHeader({ codec: CODEC_QOI, width, height });

  const paintScene = (highlight: boolean) => {
    const buf = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        if (y < 42) {
          buf[i] = 24; buf[i + 1] = 28; buf[i + 2] = 38;
        } else if (x < 210) {
          buf[i] = 17; buf[i + 1] = 19; buf[i + 2] = 25;
        } else {
          buf[i] = 12; buf[i + 1] = 14; buf[i + 2] = 19;
        }
        buf[i + 3] = 255;
      }
    }
    // Draw clean card + button at (620, 320)
    for (let y = 180; y < 380; y += 1) {
      for (let x = 280; x < 840; x += 1) {
        const i = (y * width + x) * 4;
        buf[i] = 26; buf[i + 1] = 30; buf[i + 2] = 42;
      }
    }
    for (let y = 308; y < 352; y += 1) {
      for (let x = 620; x < 790; x += 1) {
        const i = (y * width + x) * 4;
        buf[i] = highlight ? 37 : 59;
        buf[i + 1] = highlight ? 99 : 130;
        buf[i + 2] = highlight ? 235 : 246;
      }
    }
    return buf;
  };

  const f0 = paintScene(false);
  const f1 = paintScene(true);
  const kfChunk = encodeKeyframeChunk(encodeQoi(f0, width, height));

  // Build 128x128 tile diff for f1 where button region (x=620..790, y=308..352) changed
  const dirtyTileCoords = [
    { col: 4, row: 2 },
    { col: 5, row: 2 },
    { col: 6, row: 2 },
  ];
  const encodedTiles = dirtyTileCoords.map(({ col, row }) => {
    const tx = col * 128;
    const ty = row * 128;
    const tw = Math.min(128, width - tx);
    const th = Math.min(128, height - ty);
    const tileBuf = new Uint8Array(tw * th * 4);
    for (let dy = 0; dy < th; dy += 1) {
      const src = ((ty + dy) * width + tx) * 4;
      tileBuf.set(f1.subarray(src, src + tw * 4), dy * tw * 4);
    }
    return { col, row, bytes: encodeQoi(tileBuf, tw, th) };
  });
  const deltaChunk = encodeDeltaChunk(encodedTiles);

  const screenCvf = new Uint8Array(header.length + kfChunk.length + deltaChunk.length);
  screenCvf.set(header, 0);
  screenCvf.set(kfChunk, header.length);
  screenCvf.set(deltaChunk, header.length + kfChunk.length);

  const idx0 = encodeIndexRecord({ tMs: 0, kind: FRAME_KEYFRAME, keyframeIndex: 0, offset: header.length, length: kfChunk.length });
  const idx1 = encodeIndexRecord({ tMs: 1800, kind: FRAME_DELTA_TILES, keyframeIndex: 0, offset: header.length + kfChunk.length, length: deltaChunk.length });
  const framesIdx = new Uint8Array(48);
  framesIdx.set(idx0, 0);
  framesIdx.set(idx1, 24);

  const eventsJsonl = JSON.stringify({
    t: 1800,
    kind: 'click',
    nx: 0.73,
    ny: 0.61,
    target: { name: 'Apply', controlType: 'Button', bbox: { x: 0.64, y: 0.57, w: 0.18, h: 0.08 }, source: 'uia', isPassword: false },
  });
  const cursorJsonl = [
    JSON.stringify({ t: 0, nx: 0.25, ny: 0.25, visible: true, shape: 'arrow', down: false }),
    JSON.stringify({ t: 1500, nx: 0.72, ny: 0.61, visible: true, shape: 'hand', down: false }),
    JSON.stringify({ t: 1800, nx: 0.73, ny: 0.61, visible: true, shape: 'hand', down: true }),
    JSON.stringify({ t: 2100, nx: 0.73, ny: 0.61, visible: true, shape: 'arrow', down: false }),
    JSON.stringify({ t: 4500, nx: 0.73, ny: 0.61, visible: true, shape: 'arrow', down: false }),
  ].join('\n');

  const manifest: CvcapManifest = {
    schema: CVCAP_SCHEMA,
    id: 'demo_settings_01',
    shotId: null,
    createdAt: Date.now(),
    source: { mode: 'window', appName: 'Code.exe', windowTitle: 'settings.json', os: 'windows' },
    video: { width, height, dpiScale: 1.5, nominalFps: 60, durationMs: 4800, encoding: 'cvf-tile-qoi', tileSize: 128, keyframeIntervalMs: 2000, frameCount: 2 },
    tracks: { framesIndex: 'screen/frames.idx', screenStream: 'screen/screen.cvf', cursor: 'cursor.jsonl', events: 'events.jsonl', micAudio: null, systemAudio: null, camera: null, edit: 'edit.json' },
  };
  const edit = defaultEditRecipe() as EditRecipe;
  edit.zooms = [{ id: 'z1', startMs: 1200, endMs: 3600, fx: 0.73, fy: 0.61, scale: 1.75, source: 'auto' }];

  const reader = openCvcapFromBuffers({
    manifest,
    framesIdx,
    screenCvf,
    cursorJsonl,
    eventsJsonl,
    editJson: edit,
  }) as unknown as CvcapReaderHandle;

  return { packageId: manifest.id, packageDir: 'demo_settings_01.cvcap', reader };
}
