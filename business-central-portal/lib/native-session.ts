import type { Session } from "./types";
import type { NativeStorageBridge } from "./theme-storage";

// Serialize changes so an older token write cannot complete after sign-out.
export function createNativeSessionSync() {
  let pending = Promise.resolve();
  let generation = 0;
  return (bridge: NativeStorageBridge, session: Session | null) => {
    const current = ++generation;
    pending = pending
      .catch(() => undefined)
      .then(async () => {
        if (current !== generation) return;
        if (!session?.access_token) {
          await Promise.allSettled([
            bridge.remove("bc.access_token"),
            bridge.remove("access_token"),
          ]);
          return;
        }
        if (session.user?.merchant_id) {
          await bridge.set("bc.merchant_id", session.user.merchant_id);
        }
        if (current === generation) await bridge.set("bc.access_token", session.access_token);
      });
    return pending;
  };
}
