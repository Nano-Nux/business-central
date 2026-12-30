import { createRoot } from "react-dom/client";
import { lazy, Suspense, useMemo, type ComponentType } from "react";
import { AuthProvider } from "../lib/auth";
import { ShopProvider } from "../lib/shop";
import { OfflineProvider } from "../lib/offline";
import { I18nProvider } from "../lib/i18n";
import { ThemeSync } from "../components/theme-sync";
import { AppShell } from "../components/app-shell";
import { Loading } from "../components/ui";
import { AppDialogHost } from "../components/app-dialogs";
import { AppUpdateHost } from "../components/app-update";
import { lockAfterAppClosed } from "../lib/device-access";
import { Redirect, usePathname } from "./navigation";
import "../app/globals.css";

const pages = import.meta.glob("../app/**/page.tsx") as unknown as Record<
  string,
  () => Promise<{ default: ComponentType<{ params: Promise<Record<string, string>> }> }>
>;
const routes = Object.entries(pages)
  .map(([file, load]) => {
    const parts = file
      .replace("../app", "")
      .replace("/page.tsx", "")
      .split("/")
      .filter((part) => part && !part.startsWith("("));
    const keys: string[] = [];
    const pattern = parts
      .map((part) => {
        if (part.startsWith("[")) {
          keys.push(part.slice(1, -1));
          return "([^/]+)";
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      })
      .join("/");
    return {
      regex: new RegExp(`^/${pattern}/?$`),
      keys,
      Component: lazy(load),
      workspace: file.includes("(workspace)"),
      score: keys.length,
    };
  })
  .sort((a, b) => a.score - b.score);

function Application() {
  const path = usePathname();
  const route = routes.find((candidate) => candidate.regex.test(path));
  const params = useMemo(() => {
    const match = route?.regex.exec(path);
    return Promise.resolve(
      Object.fromEntries(
        route?.keys.map((key, index) => [key, decodeURIComponent(match![index + 1])]) ?? [],
      ),
    );
  }, [path, route]);
  if (!route) return <Redirect href="/login" />;
  const content = (
    <Suspense fallback={<Loading />}>
      <route.Component key={path} params={params} />
    </Suspense>
  );
  return route.workspace ? <AppShell>{content}</AppShell> : content;
}

// Set before any providers mount, independent of WebView injection timing.
// The app passes the mode at launch; without it, never contact a backend.
const runtimeMode =
  (new URLSearchParams(window.location.search).get("bc_runtime_mode") ??
    sessionStorage.getItem("bc.native-runtime-mode")) === "ONLINE"
    ? "ONLINE"
    : "FULLY_OFFLINE";
window.BusinessCentralRuntimeMode = runtimeMode;
sessionStorage.setItem("bc.native-runtime-mode", runtimeMode);
await lockAfterAppClosed();
createRoot(document.getElementById("root")!).render(
  <>
    <ThemeSync />
    <I18nProvider>
      <AuthProvider>
        <OfflineProvider>
          <ShopProvider>
            <Suspense fallback={<p>Loading workspace…</p>}>
              <Application />
            </Suspense>
          </ShopProvider>
        </OfflineProvider>
      </AuthProvider>
      <AppDialogHost />
      <AppUpdateHost />
    </I18nProvider>
  </>,
);

// The first screen opens without waiting for the others. They are read right
// after it, so moving between screens never waits for a file.
window.setTimeout(async () => {
  for (const load of Object.values(pages)) await load().catch(() => undefined);
}, 1_500);
