import { afterEach, describe, expect, it, vi } from "vitest";
import { saveFile, savedFileMessage } from "./save-file";

type Answer = (id: string, result: unknown, error: string | null) => void;

function app(respond: (resolve: Answer, id: string) => void) {
  const messages: Record<string, string>[] = [];
  const target: Record<string, unknown> = {
    BusinessCentralFileChannel: {
      postMessage: (text: string) => {
        const message = JSON.parse(text);
        messages.push(message);
        respond(target.__businessCentralNativeFileResolve as Answer, message.id);
      },
    },
  };
  vi.stubGlobal("window", target);
  return messages;
}

describe("saveFile", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("hands the whole file to the phone app", async () => {
    const messages = app((resolve, id) => resolve(id, "downloads", null));
    const bytes = new Uint8Array(100_000).map((_, index) => index % 256);
    const saved = await saveFile(new Blob([bytes], { type: "application/pdf" }), "INV-1.pdf");
    expect(saved).toBe("downloads");
    expect(messages[0]).toMatchObject({ name: "INV-1.pdf", type: "application/pdf" });
    expect(Buffer.from(messages[0].data, "base64").equals(Buffer.from(bytes))).toBe(true);
    expect(savedFileMessage(saved, "INV-1.pdf")).toBe("INV-1.pdf was saved to Downloads.");
  });

  it("reports a failed save", async () => {
    app((resolve, id) => resolve(id, null, "The file could not be saved."));
    await expect(saveFile(new Blob(["a"]), "a.pdf")).rejects.toThrow("could not be saved");
  });

  it("says so when the installed app cannot save files yet", async () => {
    vi.stubGlobal("window", { BusinessCentralDatabaseChannel: { postMessage: vi.fn() } });
    await expect(saveFile(new Blob(["a"]), "a.pdf")).rejects.toThrow("latest version of the app");
  });
});
