// Logo and company stamp of the organisation (PRO-252): PNG files in the private bucket
// « branding » (supabase/migrations/20261208_logo_and_stamp.sql), their paths on the
// organisation. Files are never overwritten: each upload gets a new name, so documents issued
// with an earlier stamp keep it.

import { supabase } from '@/lib/supabase';
import { blobToDataUrl, prepareBrandingImage, type BrandingKind } from '@/lib/branding';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';
const BUCKET = 'branding';

export interface OrgBranding { logoPath: string; stampPath: string }

// Demo mode: images kept in memory, as data: URLs
const mockFiles = new Map<string, string>();
const mockBranding: OrgBranding = { logoPath: '', stampPath: '' };
/** Demo mode: the stamp a document issued now freezes (the database does it otherwise). */
export const mockStampPath = () => mockBranding.stampPath;

/** The organisation's current logo and stamp paths ('' when none, or before the migration). */
export async function fetchBranding(orgId: string): Promise<OrgBranding> {
  if (MOCK) return { ...mockBranding };
  const { data, error } = await supabase.from('organizations').select('logo_path, stamp_path').eq('id', orgId).single();
  if (error) throw error;
  const row = data as { logo_path?: string | null; stamp_path?: string | null };
  return { logoPath: row.logo_path ?? '', stampPath: row.stamp_path ?? '' };
}

const column = (kind: BrandingKind) => (kind === 'logo' ? 'logo_path' : 'stamp_path');

/** Turns the file into a PNG, stores it and makes it the organisation's logo or stamp. Returns its path. */
export async function uploadBranding(orgId: string, kind: BrandingKind, file: File): Promise<string> {
  const png = await prepareBrandingImage(file, kind);
  const path = `${orgId}/${kind}-${crypto.randomUUID()}.png`;
  if (MOCK) {
    mockFiles.set(path, await blobToDataUrl(png));
    if (kind === 'logo') mockBranding.logoPath = path; else mockBranding.stampPath = path;
    return path;
  }
  const up = await supabase.storage.from(BUCKET).upload(path, png, { contentType: 'image/png', upsert: false });
  if (up.error) throw up.error;
  const { error } = await supabase.from('organizations').update({ [column(kind)]: path }).eq('id', orgId);
  if (error) throw error;
  return path;
}

/** The organisation no longer has a logo or a stamp. The file stays: issued documents may use it. */
export async function removeBranding(orgId: string, kind: BrandingKind): Promise<void> {
  if (MOCK) {
    if (kind === 'logo') mockBranding.logoPath = ''; else mockBranding.stampPath = '';
    return;
  }
  const { error } = await supabase.from('organizations').update({ [column(kind)]: null }).eq('id', orgId);
  if (error) throw error;
}

// Images already read, by path: a path always holds the same image
const cache = new Map<string, Promise<string>>();

/** The image at `path` as a data: URL, or '' without a path. Read once per session. */
export function brandingImage(path: string | null | undefined): Promise<string> {
  if (!path) return Promise.resolve('');
  if (MOCK) return Promise.resolve(mockFiles.get(path) ?? '');
  let hit = cache.get(path);
  if (!hit) {
    hit = supabase.storage.from(BUCKET).download(path).then(({ data, error }) => {
      if (error || !data) throw error ?? new Error('image not found');
      return blobToDataUrl(data);
    });
    // A failure is not kept: the next document tries again
    hit.catch(() => cache.delete(path));
    cache.set(path, hit);
  }
  return hit;
}

/** Like brandingImage(), but '' when the image can't be read: a document still prints without it. */
export async function brandingImageOrNone(path: string | null | undefined): Promise<string> {
  try { return await brandingImage(path); } catch (err) {
    console.warn('[branding] image not read:', path, err);
    return '';
  }
}

/**
 * The images a PDF prints: the current logo, and the stamp frozen on the document at issue
 * (none for quotes and drafts). An image that can't be read is left out, never blocking the PDF.
 */
export async function documentImages(logoPath: string, stampPath?: string): Promise<{ logo?: string; stamp?: string }> {
  const [logo, stamp] = await Promise.all([brandingImageOrNone(logoPath), brandingImageOrNone(stampPath)]);
  return { logo: logo || undefined, stamp: stamp || undefined };
}
