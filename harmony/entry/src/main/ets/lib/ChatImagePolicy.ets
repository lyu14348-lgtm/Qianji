import { Attachment } from './Models';

// Restrict inline previews to known raster formats. Other attachments keep the normal file action.
export function isChatImage(file: Attachment): boolean {
  return /\.(png|apng|jpg|jpeg|jpe|jfif|webp|gif|bmp)$/i.test(file.name.trim()) &&
    Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 10 * 1024 * 1024;
}

function startsWith(bytes: Uint8Array, offset: number, signature: number[]): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

export function isRasterPayload(data: ArrayBuffer): boolean {
  const b = new Uint8Array(data);
  return startsWith(b, 0, [137, 80, 78, 71, 13, 10, 26, 10]) ||
    startsWith(b, 0, [255, 216, 255]) ||
    startsWith(b, 0, [71, 73, 70, 56, 55, 97]) ||
    startsWith(b, 0, [71, 73, 70, 56, 57, 97]) ||
    (startsWith(b, 0, [82, 73, 70, 70]) && startsWith(b, 8, [87, 69, 66, 80])) ||
    startsWith(b, 0, [66, 77]);
}

export interface PreviewSize { width: number; height: number; }

export interface PreviewTransform { scale: number; x: number; y: number; }

// Limit dragging to the actual fitted image, not the whole viewport including letterboxing.
export function fitImageView(source: PreviewSize, viewport: PreviewSize, scale: number, x: number, y: number): PreviewTransform {
  if (source.width <= 0 || source.height <= 0 || viewport.width <= 0 || viewport.height <= 0 ||
    !Number.isFinite(scale) || !Number.isFinite(x) || !Number.isFinite(y) || scale <= 1) {
    return { scale: 1, x: 0, y: 0 };
  }
  const zoom = Math.min(scale, 4);
  const ratio = Math.min(viewport.width / source.width, viewport.height / source.height) * zoom;
  const maxX = Math.max(0, (source.width * ratio - viewport.width) / 2);
  const maxY = Math.max(0, (source.height * ratio - viewport.height) / 2);
  return { scale: zoom, x: Math.min(maxX, Math.max(-maxX, x)), y: Math.min(maxY, Math.max(-maxY, y)) };
}

export function previewSize(width: number, height: number, full: boolean): PreviewSize | undefined {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
    width > 16384 || height > 16384 || width * height > 32000000) return undefined;
  const maxEdge = full ? 2560 : 512;
  const maxPixels = full ? 4000000 : 196608;
  const scale = Math.min(1, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}
