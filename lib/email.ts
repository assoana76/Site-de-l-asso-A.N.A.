import 'server-only';

/**
 * Envoi d'e-mails via l'API de Brevo.
 * Variables Vercel nécessaires : BREVO_API_KEY, EMAIL_EXPEDITEUR.
 * Sans clé Brevo, rien n'est envoyé mais l'inscription fonctionne quand même.
 */

export type Email = { a: string; nom: string; sujet: string; html: string; texte: string };

export async function envoyerEmail(m: Email): Promise<void> {
  const cle = process.env.BREVO_API_KEY;
  const expediteur = process.env.EMAIL_EXPEDITEUR;
  if (!cle || !expediteur) throw new Error('Brevo non configuré (BREVO_API_KEY ou EMAIL_EXPEDITEUR manquant)');

  const rep = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': cle, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: "A.N.A. – Accueil des Nouveaux Arrivants", email: expediteur },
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
