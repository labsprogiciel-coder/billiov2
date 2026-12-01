// The organisation's logo and company stamp (« cachet », PRO-252).
// Every upload is turned into a PNG in the browser before it is stored: the PDF engine reads
// PNG and JPG only (not SVG), and a PNG keeps a stamp's background transparent.

export type BrandingKind = 'logo' | 'stamp';

/** A problem with the chosen image, in the user's words. */
export class BrandingError extends Error {}

/** What the file picker accepts, and the largest file. */
export const BRANDING_ACCEPT = 'image/png,image/jpeg,image/svg+xml';
export const BRANDING_MAX_BYTES = 2 * 1024 * 1024;
/** Longest side of the stored image, in pixels: sharp in print, light in the PDF. */
export const BRANDING_MAX_SIDE = 800;

export function brandingFileError(file: Pick<File, 'type' | 'size'>): string | null {
  if (!BRANDING_ACCEPT.split(',').includes(file.type)) return 'Formats acceptés : PNG, JPG ou SVG.';
  if (file.size > BRANDING_MAX_BYTES) return 'L’image dépasse 2 Mo.';
  return null;
}

/** The size to draw an image at so that its longest side is at most `max`. */
export function fitWithin(width: number, height: number, max = BRANDING_MAX_SIDE): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: max, height: max };
  const k = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/**
 * Makes the near-white pixels of an RGBA buffer transparent, in place: the paper around a
 * photographed or scanned stamp. Pixels between `soft` and `hard` fade, so edges stay smooth.
 */
export function clearWhiteBackground(data: Uint8ClampedArray, soft = 200, hard = 240): void {
  for (let i = 0; i < data.length; i += 4) {
    const light = Math.min(data[i], data[i + 1], data[i + 2]);
    if (light >= hard) data[i + 3] = 0;
    else if (light > soft) data[i + 3] = Math.round(data[i + 3] * (hard - light) / (hard - soft));
  }
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new BrandingError('Cette image ne peut pas être lue.')); };
    img.src = url;
  });
}

/** The file as a PNG of at most BRANDING_MAX_SIDE pixels; a stamp also loses its white background. */
export async function prepareBrandingImage(file: File, kind: BrandingKind): Promise<Blob> {
  const err = brandingFileError(file);
  if (err) throw new BrandingError(err);
  const img = await loadImage(file);
  // An SVG without a size reports 0: draw it at the largest size
  const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new BrandingError('Cette image ne peut pas être lue.');
  ctx.drawImage(img, 0, 0, width, height);
  if (kind === 'stamp') {
    const pixels = ctx.getImageData(0, 0, width, height);
    clearWhiteBackground(pixels.data);
    ctx.putImageData(pixels, 0, 0);
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new BrandingError('Cette image ne peut pas être lue.');
  if (blob.size > BRANDING_MAX_BYTES) throw new BrandingError('L’image reste trop lourde. Essayez une image plus simple.');
  return blob;
}

/** A blob as a data: URL (the PDF engine and <img> both read it, without a network request). */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

