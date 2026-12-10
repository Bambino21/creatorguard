export type EmailDelivery = 'sent' | 'not_configured';

export async function sendNotificationEmail(
  input: { to: string; subject: string; text: string; idempotencyKey: string },
  options: {
    apiKey?: string;
    from?: string;
    fetcher?: typeof fetch;
  } = {},
): Promise<EmailDelivery> {
  const apiKey = (options.apiKey ?? process.env.RESEND_API_KEY)?.trim();
  const from = (options.from ?? process.env.RESEND_FROM_EMAIL)?.trim();
  if (!apiKey && !from) {
    console.info('Correo de notificaciones no configurado; no se envió ningún mensaje.');
    return 'not_configured';
  }
  if (!apiKey || !from) {
    throw new Error('Configura RESEND_API_KEY y RESEND_FROM_EMAIL para enviar correo.');
  }
  if (!input.to.trim() || !input.subject.trim() || !input.text.trim() ||
      !/^[A-Za-z0-9._/-]{1,256}$/.test(input.idempotencyKey)) {
    throw new Error('Los datos de la notificación por correo no son válidos.');
  }
  const response = await (options.fetcher ?? fetch)('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    body: JSON.stringify({
      from,
      to: [input.to.trim()],
      subject: input.subject,
      text: input.text,
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`El servicio de correo respondió con HTTP ${response.status}.`);
  }
  return 'sent';
}
