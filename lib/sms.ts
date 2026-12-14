import 'server-only';

/**
 * Envoi de SMS via Brevo (payant : crédits SMS à acheter chez Brevo).
 * Variables Vercel : BREVO_API_KEY + SMS_EXPEDITEUR (11 caractères max, ex. "ANA Rouen").
 * Les SMS ne partent que si ces variables existent ET si "SMS activés" est coché
 * dans Paramètres de l'espace organisateurs.
 * ⚠️ À tester avec un petit envoi lors de l'activation.
 */
export function smsConfigure(): boolean {
  return Boolean(process.env.BREVO_API_KEY && process.env.SMS_EXPEDITEUR);
}

export async function envoyerSms(telephone: string, texte: string): Promise<void> {
  if (!smsConfigure()) throw new Error('SMS non configurés (BREVO_API_KEY et SMS_EXPEDITEUR)');
  const rep = await fetch('https://api.brevo.com/v3/transactionalSMS/sms', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY!,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: process.env.SMS_EXPEDITEUR!.slice(0, 11),
      recipient: telephone.replace(/^\+/, ''),
      content: texte,
      type: 'transactional',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!rep.ok) throw new Error(`Brevo SMS a refusé l'envoi (${rep.status}) : ${(await rep.text()).slice(0, 300)}`);
}
