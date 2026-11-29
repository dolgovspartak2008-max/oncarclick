/** Основной домен сайта — его видят клиенты и поисковики. */
export const MAIN_ORIGIN = "https://www.oncarclick.com";

/** Технический адрес проекта на Vercel. Он принадлежит Vercel, а не регистратору домена, поэтому работает,
    даже если основной домен не продлён, приостановлен регистратором (clientHold) или у него сломан DNS.
    Это запасной адрес сайта и адрес вебхуков Telegram. */
export const VERCEL_ORIGIN = "https://oncarclik.vercel.app";

function httpsOrigin(raw: string | undefined) {
  const value = (raw ?? "").trim();
  if (!value) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    return url.protocol === "https:" ? url.origin : null; // Telegram принимает только https
  } catch {
    return null;
  }
}

/** Адрес для вебхуков Telegram: TELEGRAM_WEBHOOK_ORIGIN, а если её нет — технический адрес Vercel.
    Основной домен сюда намеренно не подставляем: когда регистратор приостановил домен, вебхук на нём
    «умирает», и кнопки ботов (в том числе пересылка заявок) перестают работать.
    Заголовок Host тоже не используем: его присылает клиент, и подделанный Host увёл бы вебхук на чужой сервер. */
export function webhookOrigin(override = process.env.TELEGRAM_WEBHOOK_ORIGIN) {
  if (override?.trim()) return httpsOrigin(override);
  return VERCEL_ORIGIN;
}
