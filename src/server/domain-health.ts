/* Проверка основного домена.
   Сайт на Vercel может быть полностью исправен, а по домену не открываться: регистратор приостановил домен
   (clientHold — например, не подтверждён email владельца), домен не продлён или сломан DNS. Кодом сайта это
   не чинится, поэтому ежедневный крон проверяет домен и, если что-то не так, пишет администраторам бота. */
import { esc } from "./telegram";
import { MAIN_ORIGIN, VERCEL_ORIGIN } from "./site";

type RdapEvent = { eventAction?: unknown; eventDate?: unknown };
export type RdapDomain = { status?: unknown; events?: unknown };
export type DomainReport = { host: string; domain: string; problems: string[] };
type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** За сколько дней до окончания регистрации начинаем напоминать о продлении. */
export const EXPIRY_WARN_DAYS = 30;

const norm = (value: unknown) => String(value).toLowerCase().replace(/[^a-z]/g, ""); // «client hold» и «clientHold» — одно и то же
const HOLD = new Set(["clienthold", "serverhold"]);
const DELETING = new Set(["redemptionperiod", "pendingdelete", "pendingrestore"]);

const dateRu = (date: Date) => date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Moscow" });

/** Проблемы по данным реестра (RDAP): приостановка, удаление, скорое окончание регистрации. */
export function rdapProblems(data: RdapDomain, now = new Date()): string[] {
  const status = Array.isArray(data.status) ? data.status.map(norm) : [];
  const problems: string[] = [];
  if (status.some((s) => DELETING.has(s))) {
    problems.push("Домен не продлён и удаляется (статус redemptionPeriod / pendingDelete). Срочно продлите его у регистратора (REG.RU).");
  } else if (status.some((s) => HOLD.has(s))) {
    problems.push(
      "Регистратор приостановил домен (статус clientHold / serverHold), поэтому DNS его не отдаёт и сайт по домену не открывается. "
      + "Обычно причина — не подтверждён email владельца домена (по правилам ICANN его нужно подтвердить в течение 15 дней после регистрации "
      + "или смены данных) либо не подтверждены данные владельца. Зайдите в личный кабинет REG.RU → «Домены» → домен и выполните требование "
      + "(письмо «Подтвердите адрес электронной почты» могло попасть в спам) или напишите в поддержку REG.RU."
    );
  }
  const events = Array.isArray(data.events) ? (data.events as RdapEvent[]) : [];
  const raw = events.find((e) => e?.eventAction === "expiration")?.eventDate;
  const expires = typeof raw === "string" ? new Date(raw) : null;
  if (expires && !Number.isNaN(expires.getTime())) {
    const days = Math.floor((expires.getTime() - now.getTime()) / 86_400_000);
    if (days < 0) problems.push(`Срок регистрации домена истёк ${dateRu(expires)}. Продлите его в REG.RU.`);
    else if (days < EXPIRY_WARN_DAYS) problems.push(`Регистрация домена заканчивается ${dateRu(expires)} (осталось ${days} дн.). Продлите его в REG.RU и включите автопродление.`);
  }
  return problems;
}

/** RDAP-сервер реестра: для .com/.net — Verisign, для остальных зон — общий справочник rdap.org. */
export function rdapUrl(domain: string) {
  const zone = domain.split(".").pop();
  return zone === "com" || zone === "net"
    ? `https://rdap.verisign.com/${zone}/v1/domain/${encodeURIComponent(domain)}`
    : `https://rdap.org/domain/${encodeURIComponent(domain)}`;
}

/** Тело ответа не нужно — освобождаем соединение, не дожидаясь. */
const discard = (response: Response) => { response.body?.cancel().catch(() => {}); };

/** Данные реестра; "missing" — реестр не знает домен (404), null — справочник временно недоступен. */
async function fetchRdap(domain: string, fetcher: Fetcher): Promise<RdapDomain | "missing" | null> {
  try {
    const response = await fetcher(rdapUrl(domain), { headers: { Accept: "application/rdap+json" }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      discard(response);
      // 404 у реестра — домен не зарегистрирован (освободился); остальное — временный сбой справочника
      return response.status === 404 ? "missing" : null;
    }
    return await response.json() as RdapDomain;
  } catch (error) {
    console.error("domain rdap check failed", error instanceof Error ? error.message : error);
    return null; // справочник недоступен — по нему тревогу не поднимаем
  }
}

/** Понятная причина сетевой ошибки fetch (undici кладёт код в cause). */
export function networkReason(error: unknown) {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "сервер не ответил за 10 секунд";
  const code = error instanceof Error ? String((error.cause as { code?: unknown } | undefined)?.code ?? "") : "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "домен не находится в DNS";
  if (/CERT|SSL|TLS/i.test(code)) return "проблема с SSL-сертификатом";
  if (code === "ECONNREFUSED" || code === "ECONNRESET") return "сервер сбрасывает соединение";
  return "сетевая ошибка";
}

/** Открывается ли главная страница по домену. Две попытки, чтобы случайный сбой сети не поднимал тревогу. */
export async function siteProblem(origin: string, fetcher: Fetcher, attempts = 2, pauseMs = 3_000): Promise<string | null> {
  let problem: string | null = null;
  for (let i = 0; i < attempts; i += 1) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    try {
      const response = await fetcher(`${origin}/`, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000) });
      discard(response);
      if (response.status < 500) return null;
      problem = `Сайт ${origin} отвечает ошибкой ${response.status}.`;
    } catch (error) {
      problem = `Сайт ${origin} не открывается: ${networkReason(error)}.`;
    }
  }
  return problem;
}

/** Проверяет основной домен: статус у регистратора, срок регистрации и открывается ли сайт. */
export async function checkMainDomain(origin = MAIN_ORIGIN, fetcher: Fetcher = fetch, now = new Date(), pauseMs = 3_000): Promise<DomainReport> {
  const host = new URL(origin).hostname;
  const domain = host.replace(/^www\./, "");
  const [rdap, site] = await Promise.all([fetchRdap(domain, fetcher), siteProblem(origin, fetcher, 2, pauseMs)]);
  const problems = rdap === "missing"
    ? ["Реестр не знает этот домен — регистрация закончилась или домен удалён. Срочно проверьте его в REG.RU."]
    : rdap ? rdapProblems(rdap, now) : [];
  if (site) problems.push(site);
  return { host, domain, problems };
}

/** Текст предупреждения для администраторов (HTML-разметка Telegram). */
export function domainAlertText(report: DomainReport, fallback = VERCEL_ORIGIN) {
  return [
    `⚠️ <b>Проблема с доменом ${esc(report.domain)}</b>`,
    "",
    ...report.problems.map((p) => `• ${esc(p)}`),
    "",
    `Сам сайт исправен и открывается по запасному адресу: ${esc(fallback)}`,
    "Бот и заявки с сайта работают через этот адрес.",
    "Сообщение повторяется раз в сутки, пока проблема не будет устранена."
  ].join("\n");
}

/** Ежедневная проверка из крона: при проблемах пишет администраторам. Ошибки не пробрасывает — только в логи. */
export async function alertDomainProblems(
  notify: (text: string) => Promise<number>,
  check: () => Promise<DomainReport> = () => checkMainDomain()
): Promise<"ok" | "problem" | "skipped"> {
  try {
    const report = await check();
    if (!report.problems.length) return "ok";
    console.warn("main domain problems", report.domain, report.problems);
    if (process.env.TELEGRAM_BOT_TOKEN) {
      const delivered = await notify(domainAlertText(report)).catch((error: unknown) => {
        console.error("domain alert not delivered", error instanceof Error ? error.message : error);
        return 0;
      });
      if (!delivered) console.error("domain alert: ни одному администратору не доставлено");
    }
    return "problem";
  } catch (error) {
    console.error("domain check failed", error instanceof Error ? error.message : error);
    return "skipped";
  }
}
