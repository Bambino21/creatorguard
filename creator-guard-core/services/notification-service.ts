export class NotificationService {
  static async sendAlert(userId: string, title: string, message: string): Promise<void> {
    const discordWebhookUrl = process.env.DISCORD_WEBHOOK_URL;
    const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN;
    const telegramChatId = process.env.TELEGRAM_CHAT_ID;

    const sendToDiscord = async (): Promise<void> => {
      if (!discordWebhookUrl) {
        return;
      }

      try {
        const response = await fetch(discordWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: `**${title}**\n${message}` }),
        });
        if (!response.ok) {
          throw new Error(`Discord respondió con HTTP ${response.status}.`);
        }
      } catch (error: unknown) {
        console.error('No se pudo enviar la alerta a Discord:', error);
      }
    };

    const sendToTelegram = async (): Promise<void> => {
      if (!telegramBotToken || !telegramChatId) {
        return;
      }

      try {
        const response = await fetch(
          `https://api.telegram.org/bot${telegramBotToken}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: telegramChatId,
              text: `*${title}*\n${message}`,
              parse_mode: 'Markdown',
            }),
          },
        );
        if (!response.ok) {
          throw new Error(`Telegram respondió con HTTP ${response.status}.`);
        }
      } catch (error: unknown) {
        console.error('No se pudo enviar la alerta a Telegram:', error);
      }
    };

    await Promise.allSettled([sendToDiscord(), sendToTelegram()]);
  }
}
