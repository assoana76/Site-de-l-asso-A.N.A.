/**
 * Convertit un numéro saisi librement au format international (E.164).
 * 06 12 34 56 78 → +33612345678 ; 0033 6… → +336… ; +32 4… reste tel quel.
 * Renvoie null si le numéro n'est pas exploitable.
 */
export function normaliserTelephone(saisie: string): string | null {
  let t = saisie.replace(/[\s.()\-]/g, '');
  if (t.startsWith('00')) t = '+' + t.slice(2);
  if (/^0[1-9]\d{8}$/.test(t)) t = '+33' + t.slice(1); // numéro français à 10 chiffres
  if (t.startsWith('+330')) t = '+33' + t.slice(4); // erreur fréquente : +33 0 6…
  return /^\+[1-9]\d{7,14}$/.test(t) ? t : null;
}
