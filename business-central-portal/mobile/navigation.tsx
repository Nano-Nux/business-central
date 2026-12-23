import { useSyncExternalStore, useMemo, useEffect, type AnchorHTMLAttributes } from "react";

const subscribe = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
};
const snapshot = () => window.location.pathname + window.location.search;
function navigate(href: string, replace = false) {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin) {
    window.location.assign(href);
    return;
  }
  window.history[replace ? "replaceState" : "pushState"]({}, "", href);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
const router = {
  push: (href: string) => navigate(href),
  replace: (href: string) => navigate(href, true),
  back: () => window.history.back(),
  forward: () => window.history.forward(),
  refresh: () => window.dispatchEvent(new Event("bc-resource-refresh")),
  prefetch: () => {},
};
export function useRouter() {
  return router;
}
export function usePathname() {
  useSyncExternalStore(subscribe, snapshot, () => "/login");
  return window.location.pathname;
}
export function useSearchParams() {
  const value = useSyncExternalStore(subscribe, snapshot, () => "/login");
  return useMemo(() => new URLSearchParams(value.split("?")[1] ?? ""), [value]);
}
export function redirect(href: string) {
  // Next's redirect pages are reused as client redirects in the embedded build.
  queueMicrotask(() => navigate(href, true));
  return null;
}
export function Redirect({ href }: { href: string }) {
  useEffect(() => navigate(href, true), [href]);
  return null;
}
export default function Link({
  href,
  onClick,
  prefetch: _prefetch,
  replace,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  prefetch?: boolean;
  replace?: boolean;
}) {
  void _prefetch;
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          props.target === "_blank" ||
          props.download
        )
          return;
        if (new URL(href, location.href).origin !== location.origin) return;
        event.preventDefault();
        navigate(href, replace);
      }}
    />
  );
}
