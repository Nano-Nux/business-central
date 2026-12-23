import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appUpdateProgress,
  appUpdatesSupported,
  checkForAppUpdate,
  dismissAppUpdate,
  installAppUpdate,
  shouldOfferAppUpdate,
  type AppUpdateCheck,
} from "./app-update";
import { resolveTranslation, translations } from "./translations";

const check: AppUpdateCheck = {
  status: "available",
  current: { version: "one", release: "1.0.0", built_at: 1 },
  latest: {
    version: "two",
    release: "1.1.0",
    built_at: 2,
    size_bytes: 10,
    notes: "",
    failed_before: false,
  },
};

describe("app updates", () => {
  let sent: { id: string; method: string }[];
  beforeEach(() => {
    sent = [];
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    vi.stubGlobal("window", {
      BusinessCentralUpdateChannel: {
        postMessage: (message: string) => sent.push(JSON.parse(message)),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is unavailable without the native channel", async () => {
    vi.stubGlobal("window", {});
    expect(appUpdatesSupported()).toBe(false);
    await expect(checkForAppUpdate()).rejects.toThrow("unavailable");
  });

  it("does not ask again about a cancelled version, but asks about the next one", () => {
    expect(shouldOfferAppUpdate(check)).toBe(true);
    dismissAppUpdate(check);
    expect(shouldOfferAppUpdate(check)).toBe(false);
    expect(shouldOfferAppUpdate({ ...check, latest: { ...check.latest!, version: "three" } })).toBe(
      true,
    );
  });

  it("does not offer updates that failed, need a new app, or do not exist", () => {
    expect(
      shouldOfferAppUpdate({ ...check, latest: { ...check.latest!, failed_before: true } }),
    ).toBe(false);
    expect(shouldOfferAppUpdate({ ...check, status: "app_required" })).toBe(false);
    expect(shouldOfferAppUpdate({ status: "current", current: check.current })).toBe(false);
  });

  it("tracks progress and clears it when an install fails", async () => {
    const labels = { installing: "Updating", done: "Updated", failed: "Failed" };
    const installing = installAppUpdate(labels);
    window.__businessCentralNativeUpdateProgress!(0.5);
    expect(appUpdateProgress.get()).toBe(0.5);
    void installAppUpdate(labels);
    expect(sent).toMatchObject([{ method: "install", payload: labels }]);
    window.__businessCentralNativeUpdateResolve!(sent[0].id, null, "invalid");
    await expect(installing).rejects.toThrow("invalid");
    expect(appUpdateProgress.get()).toBeNull();
  });

  it("is translated in every language", () => {
    for (const key of Object.keys(translations.en.settings.app_update)) {
      for (const language of ["my", "th"] as const) {
        expect(resolveTranslation(language, `settings.app_update.${key}`)).not.toBe(
          resolveTranslation("en", `settings.app_update.${key}`),
        );
      }
    }
  });
});
