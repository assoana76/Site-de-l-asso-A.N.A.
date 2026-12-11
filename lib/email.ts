import 'server-only';

import nodemailer, { type Transporter } from 'nodemailer';

/**
 * Envoi des e-mails.
 * Deux fournisseurs possibles, choisis par les variables Vercel :
 *  - Gmail (par défaut) : GMAIL_UTILISATEUR + GMAIL_MOT_DE_PASSE_APPLICATION
 *  - Brevo (plus tard, si besoin) : EMAIL_FOURNISSEUR=brevo + BREVO_API_KEY + EMAIL_EXPEDITEUR
 * Sans réglage, rien n'est envoyé mais l'inscription fonctionne quand même.
 */

export type Email = { a: string; nom: string; sujet: string; html: string; texte: string };

const NOM_EXPEDITEUR = 'A.N.A. – Accueil des Nouveaux Arrivants';

export function fournisseurEmail(): 'gmail' | 'brevo' | null {
  if (process.env.EMAIL_FOURNISSEUR === 'brevo') {
    return process.env.BREVO_API_KEY && process.env.EMAIL_EXPEDITEUR ? 'brevo' : null;
  }
  return process.env.GMAIL_UTILISATEUR && process.env.GMAIL_MOT_DE_PASSE_APPLICATION ? 'gmail' : null;
}

export async function envoyerEmail(m: Email): Promise<void> {
  const fournisseur = fournisseurEmail();
  if (fournisseur === 'gmail') return envoyerParGmail(m);
  if (fournisseur === 'brevo') return envoyerParBrevo(m);
  throw new Error('E-mails non configurés (ajoutez GMAIL_UTILISATEUR et GMAIL_MOT_DE_PASSE_APPLICATION dans Vercel)');
}

/* ---------- Gmail ---------- */
let transporteur: Transporter | null = null;

async function envoyerParGmail(m: Email): Promise<void> {
  const utilisateur = process.env.GMAIL_UTILISATEUR!.trim();
  if (!transporteur) {
    transporteur = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: utilisateur,
        // Google affiche le mot de passe d'application avec des espaces : on les retire
        pass: process.env.GMAIL_MOT_DE_PASSE_APPLICATION!.replace(/\s/g, ''),
      },
      connectionTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }
  await transporteur.sendMail({
    from: { name: NOM_EXPEDITEUR, address: utilisateur }, // Gmail impose d'envoyer depuis le compte lui-même
    to: { name: m.nom, address: m.a },
    replyTo: utilisateur,
    subject: m.sujet,
    html: m.html,
    text: m.texte,
  });
}

/* ---------- Brevo ---------- */
async function envoyerParBrevo(m: Email): Promise<void> {
  const rep = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY!,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: NOM_EXPEDITEUR, email: process.env.EMAIL_EXPEDITEUR },
      to: [{ email: m.a, name: m.nom }],
      subject: m.sujet,
      htmlContent: m.html,
      textContent: m.texte,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!rep.ok) {
    throw new Error(`Brevo a refusé l'envoi (${rep.status}) : ${(await rep.text()).slice(0, 300)}`);
  }
}

/** Échappe le texte inséré dans le HTML des e-mails. */
export function h(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Habillage commun aux e-mails, aux couleurs de l'ANA. */
export function mise_en_page(titre: string, contenuHtml: string): string {
  return `<!doctype html><html lang="fr"><body style="margin:0;background:#f5f0fd;font-family:Arial,Helvetica,sans-serif;color:#2b2140">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden">
<tr><td style="background:#9457E2;padding:20px 24px;color:#ffffff;font-size:20px;font-weight:bold;font-style:italic">A.N.A. – Accueil des Nouveaux Arrivants</td></tr>
<tr><td style="padding:24px;font-size:16px;line-height:1.5">
<h1 style="margin:0 0 16px;font-size:22px;color:#9457E2;font-style:italic">${h(titre)}</h1>
${contenuHtml}
</td></tr>
<tr><td style="padding:16px 24px;background:#f5f0fd;font-size:13px;color:#6b5f80">L'équipe de l'ANA · assoana76@gmail.com</td></tr>
</table></td></tr></table></body></html>`;
}
