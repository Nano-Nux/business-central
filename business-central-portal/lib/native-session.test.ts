import { expect, it, vi } from "vitest";
import { createNativeSessionSync } from "./native-session";
import type { NativeStorageBridge } from "./theme-storage";
import type { Session } from "./types";

it("writes merchant before token and clears only the token on logout", async () => {
  const calls: string[] = [];
  const bridge: NativeStorageBridge = {
    get: vi.fn(),
    set: vi.fn(async (key, value) => {
      calls.push(`${key}:${value}`);
      return true;
    }),
    remove: vi.fn(async (key) => {
      calls.push(`remove:${key}`);
      return true;
    }),
  };
  const sync = createNativeSessionSync();
  await sync(bridge, { access_token: "token", user: { merchant_id: "merchant" } } as Session);
  await sync(bridge, null);
  expect(calls).toEqual([
    "bc.merchant_id:merchant",
    "bc.access_token:token",
    "remove:bc.access_token",
    "remove:access_token",
  ]);
});

it("does not write a stale token when logout follows an in-flight merchant write", async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bridge: NativeStorageBridge = {
    get: vi.fn(),
    set: vi.fn(async () => {
      await blocked;
      return true;
    }),
    remove: vi.fn(async () => true),
  };
  const sync = createNativeSessionSync();
  const first = sync(bridge, { access_token: "old", user: { merchant_id: "merchant" } } as Session);
  await Promise.resolve();
  await Promise.resolve();
  const logout = sync(bridge, null);
  release();
  await Promise.all([first, logout]);
  expect(bridge.set).not.toHaveBeenCalledWith("bc.access_token", "old");
  expect(bridge.remove).toHaveBeenCalledWith("bc.access_token");
});

it("removes tokens after an in-flight token write completes", async () => {
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tokenStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const calls: string[] = [];
  const bridge: NativeStorageBridge = {
    get: vi.fn(),
    set: vi.fn(async (key) => {
      if (key === "bc.access_token") {
        started();
        await blocked;
      }
      calls.push(`set:${key}`);
      return true;
    }),
    remove: vi.fn(async (key) => {
      calls.push(`remove:${key}`);
      return true;
    }),
  };
  const sync = createNativeSessionSync();
  const first = sync(bridge, { access_token: "old", user: { merchant_id: "merchant" } } as Session);
  await tokenStarted;
  const logout = sync(bridge, null);
  release();
  await Promise.all([first, logout]);
  expect(calls).toEqual([
    "set:bc.merchant_id",
    "set:bc.access_token",
    "remove:bc.access_token",
    "remove:access_token",
  ]);
});

it("waits for both token removals before writing a new session, even if one fails", async () => {
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const removalStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const calls: string[] = [];
  const bridge: NativeStorageBridge = {
    get: vi.fn(),
    set: vi.fn(async (key) => {
      calls.push(`set:${key}`);
      return true;
    }),
    remove: vi.fn(async (key) => {
      if (key === "bc.access_token") throw new Error("unavailable");
      started();
      await blocked;
      calls.push(`remove:${key}`);
      return true;
    }),
  };
  const sync = createNativeSessionSync();
  const logout = sync(bridge, null);
  await removalStarted;
  const login = sync(bridge, { access_token: "new", user: { merchant_id: "merchant" } } as Session);
  release();
  await Promise.all([logout, login]);
  expect(calls).toEqual(["remove:access_token", "set:bc.merchant_id", "set:bc.access_token"]);
});
