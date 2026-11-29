// Dates as /admin shows them (PRO-250).

/** « 31 déc. 2026 » from YYYY-MM-DD (a calendar day, so no time zone shift) */
export function fmtDay(iso: string): string {
  const d = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))));
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** « aujourd'hui », « hier », « il y a 5 j », then the date */
export function fmtAgo(isoDateTime: string, now: Date = new Date()): string {
  const t = new Date(isoDateTime);
  if (Number.isNaN(t.getTime())) return '';
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((day(now) - day(t)) / 86_400_000);
  if (days <= 0) return 'aujourd’hui';
  if (days === 1) return 'hier';
  if (days < 60) return `il y a ${days} j`;
  return t.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** « 24 nov. 2026, 10 h 12 » */
export function fmtMoment(isoDateTime: string): string {
  const t = new Date(isoDateTime);
  if (Number.isNaN(t.getTime())) return isoDateTime;
  const day = t.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${day}, ${String(t.getHours()).padStart(2, '0')} h ${String(t.getMinutes()).padStart(2, '0')}`;
}
