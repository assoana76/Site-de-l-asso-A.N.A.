/**
 * Conversions entre l'heure de Paris (saisie par les organisateurs) et l'heure universelle
 * (stockée dans la base). Gère automatiquement l'heure d'été et l'heure d'hiver.
 */
const FUSEAU = 'Europe/Paris';

function decalageParisMinutes(ms: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: FUSEAU,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  const commeUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return Math.round((commeUtc - Math.floor(ms / 60000) * 60000) / 60000);
}

/** "2026-12-19T17:00" (heure de Paris) → Date */
export function depuisSaisieParis(saisie: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(saisie);
  if (!m) return null;
  const naif = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let t = naif - decalageParisMinutes(naif) * 60000;
  const d2 = decalageParisMinutes(t);
  t = naif - d2 * 60000;
  return new Date(t);
}

/** Date → "2026-12-19T17:00" (heure de Paris), pour les champs de saisie */
export function versSaisieParis(d: Date): string {
  const t = d.getTime() + decalageParisMinutes(d.getTime()) * 60000;
  return new Date(t).toISOString().slice(0, 16);
}

/** "samedi 19 décembre 2026 à 17h00" */
export function texteParis(d: Date): string {
  const jour = new Intl.DateTimeFormat('fr-FR', {
    timeZone: FUSEAU,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
  const heure = new Intl.DateTimeFormat('fr-FR', { timeZone: FUSEAU, hour: '2-digit', minute: '2-digit' })
    .format(d)
    .replace(':', 'h');
  return `${jour} à ${heure}`;
}
