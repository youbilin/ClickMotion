export const CVCAP_SCHEMA = 'clickvideo.cvcap/1';
export const EDIT_SCHEMA = 'clickvideo.edit/1';
export const SHOTLIST_SCHEMA = 'clickvideo.shotlist/1';

export const CVCF_MAGIC = 'CVCF';
export const CVCF_VERSION = 1;

export const CODEC_WEBP = 1;
export const CODEC_QOI = 2;
export const CODEC_ZPNG = 3;
export const CODEC_LZ4 = 4;

export const FRAME_SKIP = 0;
export const FRAME_DELTA_TILES = 1;
export const FRAME_KEYFRAME = 2;

export const CVCF_HEADER_BYTES = 16;
export const CVCF_CHUNK_HEADER_BYTES = 8;
export const CVCF_DELTA_TILE_HEADER_BYTES = 8;
export const INDEX_RECORD_BYTES = 24;

export const DEFAULT_TILE_SIZE = 128;
export const DEFAULT_KEYFRAME_INTERVAL_MS = 2000;
export const DELTA_TILE_RATIO_LIMIT = 0.60;

export const CURSOR_SHAPES = Object.freeze([
  'arrow',
  'hand',
  'ibeam',
  'wait',
  'ew-resize',
  'ns-resize',
  'crosshair',
]);

export const EVENT_KINDS = Object.freeze([
  'click',
  'dblclick',
  'rightclick',
  'key',
  'wheel',
  'typing-burst',
]);

export const ENCODINGS = Object.freeze([
  'cvf-tile-webp',
  'cvf-tile-qoi',
  'cvf-tile-zpng',
  'cvf-tile-lz4',
  'mkv-ffv1',
]);

export const CAPTURE_MODES = Object.freeze([
  'window',
  'region',
  'display',
]);

export const SHOT_STATUSES = Object.freeze([
  'pending',
  'recorded',
  'approved',
]);

export const ASPECT_RATIOS = Object.freeze([
  '16:9',
  '9:16',
  '1:1',
]);

export const CAPTION_STYLES = Object.freeze([
  'editorial-serif',
  'cinema-subtitle',
  'apple-glass',
  'minimal-outline',
]);
