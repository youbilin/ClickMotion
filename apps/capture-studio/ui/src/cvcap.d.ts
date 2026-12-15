declare module '@clickvideo/cvcap' {
  export const CODEC_WEBP: number;
  export const CODEC_QOI: number;
  export const FRAME_SKIP: number;
  export const FRAME_DELTA_TILES: number;
  export const FRAME_KEYFRAME: number;
  export const CVCAP_SCHEMA: string;
  export const EDIT_SCHEMA: string;
  export const SHOTLIST_SCHEMA: string;

  export function encodeQoi(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array;
  export function decodeQoi(bytes: Uint8Array): { rgba: Uint8Array; width: number; height: number };
  export function encodeCvfHeader(opts: { codec: number; width: number; height: number }): Uint8Array;
  export function encodeKeyframeChunk(payload: Uint8Array): Uint8Array;
  export function encodeDeltaChunk(tiles: Array<{ col: number; row: number; bytes: Uint8Array }>): Uint8Array;
  export function encodeIndexRecord(rec: { tMs: number; kind: number; keyframeIndex: number; offset: number; length: number }): Uint8Array;

  export function defaultEditRecipe(): Record<string, any>;
  export function normalizeEditRecipe(raw: unknown): Record<string, any>;
  export function validateShotlist(json: unknown): { ok: boolean; errors: string[] };
  export function clusterEventsToZooms(events: any[], durationMs: number, opts?: Record<string, any>): any[];

  interface ReaderOptions {
    manifest: any;
    framesIdx: Uint8Array;
    cursorJsonl?: string;
    eventsJsonl?: string;
    editJson?: any;
    mediaUrls?: Record<string, string | null>;
    onSaveEdit?: ((recipe: any) => Promise<void>) | null;
    cacheFrames?: number;
    decodeInWorker?: boolean;
    workerFactory?: (() => Worker | null) | null;
  }

  export function openCvcapFromBuffers(opts: ReaderOptions & { screenCvf: Uint8Array }): any;
  export function openCvcapFromBlob(opts: ReaderOptions & { screenCvf: Blob }): Promise<any>;
  export function openCvcapFromBaseUrl(baseUrl: string, options?: Record<string, any>): Promise<any>;
}
