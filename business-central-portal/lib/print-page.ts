import { usingNativeDatabaseBridge } from "./native-database";

type NativePrintWindow = Window & {
  BusinessCentralPrintChannel?: { postMessage: (message: string) => void };
  __businessCentralNativePrintResolve?: (id: string, error: string | null) => void;
};

const pending = new Map<string, (error: string | null) => void>();
let nextId = 1;

/**
 * Opens the print screen for the page on show. `window.print()` does nothing in
 * the phone app's web view, so there the app itself opens it.
 */
function openPrintScreen(): Promise<void> {
  const target = window as NativePrintWindow;
  const channel = target.BusinessCentralPrintChannel;
  if (channel) {
    target.__businessCentralNativePrintResolve = (id, error) => {
      pending.get(id)?.(error);
      pending.delete(id);
    };
    return new Promise((resolve, reject) => {
      const id = String(nextId++);
      pending.set(id, (error) => (error ? reject(new Error(error)) : resolve()));
      channel.postMessage(JSON.stringify({ id, name: document.title }));
    });
  }
  // An app installed before it could print.
  if (usingNativeDatabaseBridge())
    return Promise.reject(new Error("Install the latest version of the app to print."));
  window.print();
  return Promise.resolve();
}

/** The Print button: `onMessage` gets what to tell the person, or "" to clear it. */
export function printPage(onMessage: (message: string) => void): void {
  onMessage("");
  openPrintScreen().catch((reason) =>
    onMessage(reason instanceof Error ? reason.message : "Printing failed."),
  );
}
