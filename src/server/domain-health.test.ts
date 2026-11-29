import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { alertDomainProblems, checkMainDomain, domainAlertText, networkReason, rdapProblems, rdapUrl, siteProblem } from "./domain-health";

const NOW = new Date("2026-11-30T05:00:00Z");
// Ответ реестра Verisign для приостановленного домена (сокращён)
const HELD = {
  ldhName: "ONCARCLICK.COM",
  status: ["client hold", "client transfer prohibited"],
  events: [
    { eventAction: "registration", eventDate: "2026-11-13T13:54:42Z" },
    { eventAction: "expiration", eventDate: "2027-11-13T13:54:42Z" },
    { eventAction: "last changed", eventDate: "2026-11-28T21:32:28Z" }
  ]
};
const HEALTHY = { ...HELD, status: ["client transfer prohibited"] };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/rdap+json" } });
const dnsError = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("rdapProblems", () => {
  test("clientHold — понятная причина и что делать в REG.RU", () => {
    const problems = rdapProblems(HELD, NOW);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("clientHold");
    expect(problems[0]).toContain("REG.RU");
    expect(rdapProblems({ status: ["serverHold"] }, NOW)[0]).toContain("приостановил");
  });

  test("рабочий домен с запасом по сроку — без проблем", () => {
    expect(rdapProblems(HEALTHY, NOW)).toEqual([]);
    expect(rdapProblems({}, NOW)).toEqual([]);
  });

  test("скорое окончание регистрации и удаление домена", () => {
    const soon = { status: ["active"], events: [{ eventAction: "expiration", eventDate: "2026-12-10T00:00:00Z" }] };
    expect(rdapProblems(soon, NOW)[0]).toMatch(/осталось 9 дн/);
    const expired = { status: ["redemption period"], events: [{ eventAction: "expiration", eventDate: "2026-11-01T00:00:00Z" }] };
    const problems = rdapProblems(expired, NOW);
    expect(problems[0]).toContain("удаляется");
    expect(problems[1]).toContain("истёк");
  });
});

describe("rdapUrl", () => {
  test(".com — реестр Verisign, остальные зоны — rdap.org", () => {
    expect(rdapUrl("oncarclick.com")).toBe("https://rdap.verisign.com/com/v1/domain/oncarclick.com");
    expect(rdapUrl("oncarclick.ru")).toBe("https://rdap.org/domain/oncarclick.ru");
  });
});

describe("siteProblem", () => {
  test("ответ 200 или редирект — сайт открывается", async () => {
    expect(await siteProblem("https://a.example", async () => new Response("ok"))).toBeNull();
    expect(await siteProblem("https://a.example", async () => new Response(null, { status: 308 }))).toBeNull();
  });

  test("одиночный сбой сети не поднимает тревогу", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(dnsError()).mockResolvedValue(new Response("ok"));
    expect(await siteProblem("https://a.example", fetcher, 2, 0)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test("домен не в DNS или 5xx — понятная причина", async () => {
    expect(await siteProblem("https://a.example", async () => { throw dnsError(); }, 2, 0)).toBe("Сайт https://a.example не открывается: домен не находится в DNS.");
    expect(await siteProblem("https://a.example", async () => new Response("", { status: 502 }), 1, 0)).toContain("ошибкой 502");
  });

  test("причины сетевых ошибок", () => {
    expect(networkReason(Object.assign(new Error("t"), { name: "TimeoutError" }))).toContain("10 секунд");
    expect(networkReason(Object.assign(new TypeError("fetch failed"), { cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE_CERT" } }))).toContain("сертификат");
    expect(networkReason("x")).toBe("сетевая ошибка");
  });
});

describe("checkMainDomain", () => {
  type Answer = () => Response;
  const route = (rdap: Answer | Error, site: Answer | Error) => vi.fn(async (url: string) => {
    const result = url.includes("rdap") ? rdap : site;
    if (result instanceof Error) throw result;
    return result();
  });
  const ok = () => new Response("ok");

  test("приостановленный домен: и статус реестра, и недоступность", async () => {
    const report = await checkMainDomain("https://www.oncarclick.com", route(() => json(HELD), dnsError()), NOW, 0);
    expect(report.domain).toBe("oncarclick.com");
    expect(report.host).toBe("www.oncarclick.com");
    expect(report.problems).toHaveLength(2);
    expect(report.problems[0]).toContain("clientHold");
    expect(report.problems[1]).toContain("DNS");
  });

  test("всё в порядке — пустой список", async () => {
    const report = await checkMainDomain("https://www.oncarclick.com", route(() => json(HEALTHY), ok), NOW, 0);
    expect(report.problems).toEqual([]);
  });

  test("справочник реестра недоступен — тревогу по нему не поднимаем", async () => {
    const report = await checkMainDomain("https://www.oncarclick.com", route(new Error("rdap down"), ok), NOW, 0);
    expect(report.problems).toEqual([]);
    const unavailable = await checkMainDomain("https://www.oncarclick.com", route(() => json({}, 503), ok), NOW, 0);
    expect(unavailable.problems).toEqual([]);
  });

  test("реестр не знает домен (404) — тревога", async () => {
    const report = await checkMainDomain("https://www.oncarclick.com", route(() => json({}, 404), dnsError()), NOW, 0);
    expect(report.problems[0]).toContain("Реестр не знает");
  });
});

describe("alertDomainProblems", () => {
  const report = { host: "www.oncarclick.com", domain: "oncarclick.com", problems: ["Регистратор <приостановил> домен"] };

  test("при проблеме пишет администраторам, текст экранирован и с запасным адресом", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "token");
    const notify = vi.fn().mockResolvedValue(2);
    expect(await alertDomainProblems(notify, async () => report)).toBe("problem");
    const text = notify.mock.calls[0][0] as string;
    expect(text).toContain("&lt;приостановил&gt;");
    expect(text).toContain("https://oncarclik.vercel.app");
    expect(text).toBe(domainAlertText(report));
  });

  test("всё в порядке — никому не пишет", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "token");
    const notify = vi.fn();
    expect(await alertDomainProblems(notify, async () => ({ ...report, problems: [] }))).toBe("ok");
    expect(notify).not.toHaveBeenCalled();
  });

  test("без бота или при ошибках — не падает", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    const notify = vi.fn();
    expect(await alertDomainProblems(notify, async () => report)).toBe("problem");
    expect(notify).not.toHaveBeenCalled();
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "token");
    expect(await alertDomainProblems(vi.fn().mockRejectedValue(new Error("db")), async () => report)).toBe("problem");
    expect(await alertDomainProblems(notify, async () => { throw new Error("boom"); })).toBe("skipped");
  });
});
