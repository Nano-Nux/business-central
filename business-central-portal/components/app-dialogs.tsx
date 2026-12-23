"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "@/lib/i18n";

/**
 * In-app replacements for window.confirm/alert.
 *
 * Native browser dialogs are not shown by the mobile WebView unless the host
 * installs handlers, and they cannot be styled or translated. These helpers
 * render the portal's own modal instead, so portal and mobile behave the same.
 */

type DialogRequest = {
  id: number;
  kind: "confirm" | "alert";
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  resolve: (value: boolean) => void;
};

export type ConfirmOptions = {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

let queue: DialogRequest[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function current() {
  return queue[0] ?? null;
}

function enqueue(request: Omit<DialogRequest, "id" | "resolve">): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    queue = [...queue, { ...request, id: nextId++, resolve }];
    emit();
  });
}

function settle(value: boolean) {
  const [head, ...rest] = queue;
  if (!head) return;
  queue = rest;
  emit();
  head.resolve(value);
}

export function confirmDialog(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  const destructive = /\b(delete|remove|discard|suspend)\b/i.test(message);
  return enqueue({ kind: "confirm", message, danger: options.danger ?? destructive, ...options });
}

export async function alertDialog(message: string, title?: string): Promise<void> {
  await enqueue({ kind: "alert", message, title });
}

export function AppDialogHost() {
  const request = useSyncExternalStore(subscribe, current, () => null);
  const { t } = useTranslation();
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!request) return;
    const previous = document.activeElement as HTMLElement | null;
    confirmRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        settle(request.kind === "alert");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [request]);

  if (!request) return null;
  const isConfirm = request.kind === "confirm";
  const title =
    request.title ??
    (isConfirm ? t("common.confirm", "Please confirm") : t("common.notice", "Notice"));

  return (
    <div className="modal-backdrop app-dialog-backdrop" role="presentation">
      <section
        className="modal app-dialog"
        role={isConfirm ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={`app-dialog-title-${request.id}`}
        aria-describedby={`app-dialog-message-${request.id}`}
      >
        <div className="modal-head">
          <div>
            <h2 id={`app-dialog-title-${request.id}`}>{title}</h2>
          </div>
        </div>
        <p id={`app-dialog-message-${request.id}`} className="app-dialog-message">
          {request.message}
        </p>
        <div className="modal-actions">
          {isConfirm && (
            <button type="button" className="button button-secondary" onClick={() => settle(false)}>
              <span>{request.cancelLabel ?? t("common.cancel", "Cancel")}</span>
            </button>
          )}
          <button
            ref={confirmRef}
            type="button"
            className={`button ${request.danger ? "button-danger" : "button-primary"}`}
            onClick={() => settle(true)}
          >
            <span>
              {request.confirmLabel ??
                (isConfirm ? t("common.confirm_action", "Confirm") : t("common.ok", "OK"))}
            </span>
          </button>
        </div>
      </section>
    </div>
  );
}
