import { afterEach, describe, expect, it, vi } from "vitest";
import { printPage } from "./print-page";

type Answer = (id: string, error: string | null) => void;

function app(error: string | null) {
  const messages: Record<string, string>[] = [];
  const print = vi.fn();
  const target: Record<string, unknown> = {
    print,
    BusinessCentralPrintChannel: {
      postMessage: (text: string) => {
        const message = JSON.parse(text);
        messages.push(message);
        (target.__businessCentralNativePrintResolve as Answer)(message.id, error);
      },
    },
  };
  vi.stubGlobal("window", target);
  vi.stubGlobal("document", { title: "Business Central" });
  return { messages, print };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("printPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks the phone app to print", async () => {
    const { messages, print } = app(null);
    const onMessage = vi.fn();
    printPage(onMessage);
    await settled();
    expect(messages).toEqual([{ id: expect.any(String), name: "Business Central" }]);
    expect(print).not.toHaveBeenCalled();
    expect(onMessage.mock.calls).toEqual([[""]]);
  });

  it("shows why the app could not print", async () => {
    app("The print screen could not be opened.");
    const onMessage = vi.fn();
    printPage(onMessage);
    await settled();
    expect(onMessage).toHaveBeenLastCalledWith("The print screen could not be opened.");
  });

  it("says so when the installed app cannot print yet", async () => {
    const print = vi.fn();
    vi.stubGlobal("window", { print, BusinessCentralDatabaseChannel: { postMessage: vi.fn() } });
    const onMessage = vi.fn();
    printPage(onMessage);
    await settled();
    expect(onMessage).toHaveBeenLastCalledWith("Install the latest version of the app to print.");
    expect(print).not.toHaveBeenCalled();
  });

  it("uses the browser's own printing during the click", () => {
    const print = vi.fn();
    vi.stubGlobal("window", { print });
    printPage(vi.fn());
    expect(print).toHaveBeenCalledOnce();
  });
});
