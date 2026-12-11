import { NextResponse } from 'next/server';
import { z } from 'zod';
import { creerInscription, ErreurInscription } from '@/lib/inscriptions';
import { ipClient, verifierLimite } from '@/lib/securite';
import { idSortieValide } from '@/lib/sorties';
import { normaliserTelephone } from '@/lib/telephone';

// POST /api/inscriptions : inscription à une sortie (sans compte)
export const dynamic = 'force-dynamic';

const schema = z.object({
  sortieId: z.string().refine(idSortieValide),
  prenom: z.string().trim().min(1).max(60),
  nom: z.string().trim().min(1).max(60),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(120)
    .email()
    .refine((e) => !e.includes('/')),
  telephone: z.string().trim().min(6).max(25),
  engagement: z.literal(true), // case d'engagement obligatoire (§3.3)
  versionModalites: z.string().min(1).max(20),
  siteWeb: z.string().optional(), // champ piège invisible : seuls les robots le remplissent
});

const refus = (message: string, status = 400) => NextResponse.json({ erreur: message }, { status });

export async function POST(req: Request) {
  let corps: unknown;
  try {
    corps = await req.json();
  } catch {
    return refus('Requête invalide.');
  }

  const parse = schema.safeParse(corps);
  if (!parse.success) {
    const champs = parse.error.issues.map((i) => i.path[0]);
    if (champs.includes('engagement')) return refus("Merci de cocher la case d'engagement pour valider votre inscription.");
    if (champs.includes('email')) return refus("L'adresse e-mail ne semble pas valide.");
    if (champs.includes('telephone')) return refus("Le numéro de téléphone ne semble pas valide.");
    return refus('Merci de remplir tous les champs.');
  }
  const d = parse.data;

  // Robot : on fait comme si tout s'était bien passé, sans rien enregistrer
  if (d.siteWeb) return NextResponse.json({ statut: 'confirmee' });

  const telephone = normaliserTelephone(d.telephone);
  if (!telephone) return refus('Le numéro de téléphone ne semble pas valide.');

  try {
    if (!(await verifierLimite('inscription', ipClient(req), 10, 60))) {
      return refus('Trop de tentatives. Merci de réessayer dans une heure.', 429);
    }
    const r = await creerInscription({
      sortieId: d.sortieId,
      prenom: d.prenom,
      nom: d.nom,
      email: d.email,
      telephone,
      versionModalites: d.versionModalites,
    });
    return NextResponse.json(r, { status: 201 });
  } catch (e) {
    if (e instanceof ErreurInscription) {
      return refus(e.message, e.code === 'sortie_introuvable' ? 404 : 409);
    }
    console.error('[inscription]', e);
    return refus("L'inscription n'a pas pu être enregistrée. Réessayez dans un instant.", 500);
  }
}
