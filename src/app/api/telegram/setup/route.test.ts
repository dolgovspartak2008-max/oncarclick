import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";

const { tg } = vi.hoisted(() => ({ tg: vi.fn() }));
vi.mock("@/server/telegram", () => ({ tg }));

import { VERCEL_ORIGIN, webhookOrigin } from "@/server/site";
import { POST } from "./route";

const call = (headers: Record<string, string> = {}, query = "") =>
  POST(new NextRequest(`https://evil.example/api/telegram/setup${query}`, { method: "POST", headers }));

beforeEach(() => {
  tg.mockReset().mockImplementation(async (method: string) => (method === "getMe" ? { username: "oncarclick_bot" } : true));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("TELEGRAM_SETUP_SECRET", "setup-key");
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "hook-secret");
  vi.stubEnv("TELEGRAM_WEBHOOK_ORIGIN", "https://oncarclick.example");
});

afterEach(() => vi.unstubAllEnvs());

describe("webhookOrigin", () => {
  test("TELEGRAM_WEBHOOK_ORIGIN важнее адреса по умолчанию, схема дописывается", () => {
    expect(webhookOrigin("https://a.example/")).toBe("https://a.example");
    expect(webhookOrigin("b.example")).toBe("https://b.example");
  });

  test("без настройки — технический адрес Vercel: он работает, даже если домен приостановлен", () => {
    expect(webhookOrigin("")).toBe(VERCEL_ORIGIN);
    vi.stubEnv("TELEGRAM_WEBHOOK_ORIGIN", "");
    expect(webhookOrigin()).toBe(VERCEL_ORIGIN);
    expect(VERCEL_ORIGIN).toBe("https://oncarclik.vercel.app");
  });

  test("не https — null", () => {
    expect(webhookOrigin("http://a.example")).toBeNull();
  });
});

describe("POST /api/telegram/setup", () => {
  test("TELEGRAM_SETUP_SECRET не задан — 401", async () => {
    vi.stubEnv("TELEGRAM_SETUP_SECRET", "");
    expect((await call({ "x-setup-key": "" })).status).toBe(401);
    expect(tg).not.toHaveBeenCalled();
  });

  test("неверный ключ или ключ в query string — 401", async () => {
    expect((await call({ "x-setup-key": "wrong" })).status).toBe(401);
    expect((await call({}, "?key=setup-key")).status).toBe(401);
    expect(tg).not.toHaveBeenCalled();
  });

  test("верный ключ — вебхук на заданный адрес, а не на Host запроса", async () => {
    const response = await call({ "x-setup-key": "setup-key" });
    expect(response.status).toBe(200);
    expect(tg).toHaveBeenCalledWith("setWebhook", expect.objectContaining({
      url: "https://oncarclick.example/api/telegram", secret_token: "hook-secret"
    }));
  });

  test("ошибка Telegram наружу не попадает", async () => {
    tg.mockRejectedValue(new Error("Telegram: Unauthorized token 123:ABC"));
    const response = await call({ "x-setup-key": "setup-key" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false });
  });
});
