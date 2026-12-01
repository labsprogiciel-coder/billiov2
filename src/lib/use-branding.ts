import { useEffect, useState } from 'react';
import { useApp } from '@/context/AppContext';
import { brandingImageOrNone } from '@/lib/api/branding';

/** The image at a stored path as a data: URL; '' while loading, without a path, or when unreadable. */
export function useBrandingImage(path: string | null | undefined): string {
  const [loaded, setLoaded] = useState<{ path: string; url: string }>({ path: '', url: '' });
  useEffect(() => {
    if (!path) return;
    let live = true;
    void brandingImageOrNone(path).then(url => { if (live) setLoaded({ path, url }); });
    return () => { live = false; };
  }, [path]);
  return path && loaded.path === path ? loaded.url : '';
}

/** The organisation's current logo and stamp, as data: URLs ('' when none). */
export function useOrgBranding(): { logo: string; stamp: string } {
  const { branding } = useApp();
  return { logo: useBrandingImage(branding.logoPath), stamp: useBrandingImage(branding.stampPath) };
}
