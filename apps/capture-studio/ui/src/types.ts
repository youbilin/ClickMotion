export type CaptureScope = 'window' | 'region' | 'display';
export type CaptureResolution = 'standard' | 'native';

export interface CvcapManifest {
  schema: string;
  id: string;
  shotId: string | null;
  createdAt: number;
  source: {
    mode: CaptureScope;
    appName: string;
    windowTitle: string;
    os: string;
  };
  video: {
    width: number;
    height: number;
    dpiScale: number;
    nominalFps: number;
    durationMs: number;
    encoding: string;
    tileSize: number;
    keyframeIntervalMs: number;
    frameCount: number;
  };
  tracks: {
    framesIndex: string | null;
    screenStream: string | null;
    cursor: string | null;
    events: string | null;
    micAudio: string | null;
    systemAudio: string | null;
    camera: string | null;
    edit: string | null;
  };
}

export interface ZoomEntry {
  id: string;
  startMs: number;
  endMs: number;
  fx: number;
  fy: number;
  scale: number;
  source: 'auto' | 'manual';
  locked?: boolean;
  focusPoints?: Array<{ t: number; fx: number; fy: number }>;
}

export interface SpeedRamp {
  id: string;
  startMs: number;
  endMs: number;
  rate: number;
}

export interface CutEntry {
  id: string;
  startMs: number;
  endMs: number;
  reason: string;
}

export interface RedactionEntry {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  mode: 'gaussian-blur' | 'blur' | 'mosaic' | 'solid';
  startMs: number;
  endMs: number;
}

export type SpeechModel = 'paraformer' | 'sensevoice';
export type ModelId = SpeechModel | 'vad';
export type ModelMirror = 'huggingface' | 'china';

export interface AsrProgress {
  stage: 'download' | 'analyze';
  modelId: ModelId;
  percent: number;
  pkgPath?: string;
}

export interface Transcript {
  cues: CaptionWordCue[];
  silences: Array<{ startMs: number; endMs: number }>;
  segmentCountWithoutTimestamps: number;
}

export interface CaptionWordCue {
  id: string;
  word: string;
  startMs: number;
  endMs: number;
  emphasis?: boolean;
}

export interface EditRecipe {
  schema: string;
  aspectRatio: '16:9' | '9:16' | '1:1';
  frame: {
    background: { type: 'gradient'; from: string; to: string } | { type: 'solid'; color: string };
    padding: number;
    radius: number;
    shadow: number;
  };
  cursor: {
    scale: number;
    smoothing: number;
    hideWhenIdleMs: number;
    clickRipple: boolean;
    springOmega?: number;
    springZeta?: number;
    velocityTilt?: boolean;
  };
  themeId?: string;
  suppressedZoomRanges?: Array<{ startMs: number; endMs: number }>;
  cameraPhysics?: {
    stiffnessOmega?: number;
    dampingZeta?: number;
    motionBlurEnabled?: boolean;
    motionBlurThresholdPx?: number;
    motionBlurSamples?: number;
  };
  keystrokeHud?: {
    enabled?: boolean;
    position?: 'bottom-center' | 'bottom-left' | 'bottom-right';
    durationMs?: number;
  };
  cameraPip?: {
    enabled?: boolean;
    corner?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
    sizeRatio?: number;
    radius?: number;
    backgroundRemoval?: 'none' | 'onnx-portrait';
  };
  zooms: ZoomEntry[];
  speedRamps: SpeedRamp[];
  cuts: CutEntry[];
  redactions: RedactionEntry[];
  captions: {
    style: 'cinema-subtitle' | 'apple-glass' | 'minimal-outline' | 'editorial-serif';
    cues: CaptionWordCue[];
  };
  audio: {
    micVolume: number;
    systemVolume: number;
  };
}

export interface CursorSample {
  t: number;
  nx: number;
  ny: number;
  visible: boolean;
  shape: string;
  down: boolean;
}

export interface CvcapEvent {
  t: number;
  kind: string;
  nx: number;
  ny: number;
  keys?: string[];
  target?: {
    name?: string;
    controlType?: string;
    bbox?: { x: number; y: number; w: number; h: number };
    isPassword?: boolean;
    is_password?: boolean;
  };
}

export interface FrameUpdate {
  frameIndex: number;
  data: Uint8Array;
  regions: Array<{ x: number; y: number; w: number; h: number; offset: number }>;
  release(): void;
}

export interface CvcapReaderHandle {
  readonly manifest: CvcapManifest;
  readonly durationMs: number;
  getFrameAt(timeMs: number): Promise<{ width: number; height: number; data: Uint8Array }>;
  getFrameUpdateAt(timeMs: number, baseFrameIndex: number | null): Promise<FrameUpdate>;
  getCursorAt(timeMs: number): CursorSample;
  getEvents(range?: { startMs?: number; endMs?: number }): Promise<CvcapEvent[]>;
  getMediaPaths(): { micAudio: string | null; systemAudio: string | null; camera: string | null };
  getEditRecipe(): Promise<EditRecipe>;
  saveEditRecipe(recipe: EditRecipe): Promise<void>;
  close(): Promise<void>;
}

export interface ShotItem {
  shotId: string;
  title: string;
  appHint: string;
  captureMode: CaptureScope;
  durationTargetSec: number;
  steps: string[];
  expectedEndState: string;
  teleprompter?: string | null;
  status: 'pending' | 'recorded' | 'approved';
  cvcapPath?: string | null;
}

export interface ShotlistDoc {
  schema: string;
  projectId: string;
  projectTitle: string;
  outputDir: string;
  shots: ShotItem[];
}

export interface LoadedShotlist {
  filePath: string;
  resolvedOutputDir: string;
  shotlist: ShotlistDoc;
}

export interface RecentCaptureItem {
  id: string;
  path: string;
  title: string;
  durationMs: number;
  width: number;
  height: number;
  createdAt: number;
  shotId?: string | null;
}

export interface OpenedPackage {
  cameraFailed?: boolean;
  packageId: string;
  packageDir: string;
  baseUrl?: string;
  reader: CvcapReaderHandle;
}
