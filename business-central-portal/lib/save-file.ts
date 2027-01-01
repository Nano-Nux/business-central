import { usingNativeDatabaseBridge } from "./native-database";

type NativeFileWindow = Window & {
  BusinessCentralFileChannel?: { postMessage: (message: string) => void };
  __businessCentralNativeFileResolve?: (id: string, result: unknown, error: string | null) => void;
};

const pending = new Map<
  string,
  { resolve: (result: SavedFile) => void; reject: (error: Error) => void }
>();
let nextId = 1;

/** Where the file went: the phone's Downloads, the share sheet, or the browser. */
export type SavedFile = "downloads" | "shared" | "cancelled" | "browser";

function base64(bytes: Uint8Array) {
  let binary = "";
  // In parts: a call with every byte at once can exceed the argument limit.
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/**
 * Saves a file made on this page. The phone app's web view ignores downloads of
 * such files without an error, so there the app itself saves them.
 */
export async function saveFile(blob: Blob, name: string): Promise<SavedFile> {
  const target = window as NativeFileWindow;
  const channel = target.BusinessCentralFileChannel;
  if (channel) {
    const data = base64(new Uint8Array(await blob.arrayBuffer()));
    target.__businessCentralNativeFileResolve = (id, result, error) => {
      const request = pending.get(id);
      pending.delete(id);
      if (error) request?.reject(new Error(error));
      else request?.resolve(result as SavedFile);
    };
    return new Promise((resolve, reject) => {
      const id = String(nextId++);
      pending.set(id, { resolve, reject });
      channel.postMessage(
        JSON.stringify({ id, name, type: blob.type || "application/octet-stream", data }),
      );
    });
  }
  // An app installed before it could save files.
  if (usingNativeDatabaseBridge())
    throw new Error("Install the latest version of the app to save files.");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return "browser";
}

/** What to tell the person; browsers and the share sheet show it themselves. */
export function savedFileMessage(saved: SavedFile, name: string) {
  return saved === "downloads" ? `${name} was saved to Downloads.` : "";
}
