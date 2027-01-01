import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bluetoothAvailable,
  connectPrinter,
  encodeRaster,
  encodeReceipt,
  printInvoice,
  getActivePrinter,
  scanPrinter,
  storedPrinterFontSizePx,
  storePrinterFontSizePx,
  storePrinterPaperWidthMm,
  storedPrinterPaperWidthMm,
  storedPrintMode,
  toBitmap,
  usingNativePrinterBridge,
} from "./thermal-printer";
import type { Invoice } from "./types";

vi.mock("./invoice", () => ({
  invoiceTextBlocks: async () => [{ text: "TOTAL 24", bold: true, tall: false }],
  invoiceCanvas: async () => ({
    width: 16,
    height: 400,
    getContext: () => ({
      getImageData: () => ({
        data: new Uint8ClampedArray(16 * 400 * 4).fill(0).map((_, i) => (i % 4 === 3 ? 255 : 0)),
      }),
    }),
  }),
}));

const originalWindow = globalThis.window;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: originalWindow,
  });
});

describe("native thermal printer bridge", () => {
  it("discovers and connects through the Flutter WebView bridge", async () => {
    const bridge = {
      available: vi.fn().mockResolvedValue(true),
      scan: vi.fn().mockResolvedValue({ id: "AA:BB", name: "POS-58" }),
      connect: vi.fn().mockResolvedValue(true),
      print: vi.fn().mockResolvedValue(true),
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { BusinessCentralNativePrinter: bridge },
    });

    expect(usingNativePrinterBridge()).toBe(true);
    await expect(bluetoothAvailable()).resolves.toBe(true);
    const printer = await scanPrinter();
    expect(printer).toEqual({ id: "AA:BB", name: "POS-58", native: true });
    await connectPrinter(printer);

    expect(bridge.connect).toHaveBeenCalledWith("AA:BB");
    expect(getActivePrinter()).toBe(printer);
  });
});

describe("shop printer settings", () => {
  function deviceStorage() {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
  }

  it("uses the shop's values on a device with no choice of its own", () => {
    deviceStorage();
    const shop = {
      id: "shop-a",
      address: {
        printer_font_size_px: "19",
        printer_paper_width_mm: "58",
      },
    };

    expect(storedPrinterFontSizePx(shop)).toBe(19);
    expect(storedPrinterPaperWidthMm(shop)).toBe(58);
  });

  it("keeps this device's choice over the shop's values", () => {
    deviceStorage();
    const shop = {
      id: "shop-a",
      address: { printer_font_size_px: "19", printer_paper_width_mm: "58" },
    };
    storePrinterFontSizePx(12, shop.id);
    storePrinterPaperWidthMm(80, shop.id);

    expect(storedPrinterFontSizePx(shop)).toBe(12);
    expect(storedPrinterPaperWidthMm(shop)).toBe(80);
  });
});

describe("receipt raster encoding", () => {
  function pixels(width: number, height: number, isInk: (x: number, y: number) => boolean) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (isInk(x, y)) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
    return data;
  }

  // Replays the GS v 0 commands the way a printer would and returns the ink it prints.
  function print(bytes: Uint8Array) {
    const ink = new Set<string>();
    const bands: { width: number; rows: number }[] = [];
    let y = 0;
    let offset = 0;
    while (offset < bytes.length) {
      expect([...bytes.subarray(offset, offset + 4)]).toEqual([0x1d, 0x76, 0x30, 0x00]);
      const width = bytes[offset + 4] + bytes[offset + 5] * 256;
      const rows = bytes[offset + 6] + bytes[offset + 7] * 256;
      offset += 8;
      for (let row = 0; row < rows; row++, y++)
        for (let xb = 0; xb < width; xb++, offset++)
          for (let bit = 0; bit < 8; bit++)
            if (bytes[offset] & (0x80 >> bit)) ink.add(`${xb * 8 + bit},${y}`);
      bands.push({ width, rows });
    }
    expect(offset).toBe(bytes.length);
    return { ink, bands, height: y };
  }

  it("prints exactly the source pixels and height", () => {
    const width = 100;
    const height = 700;
    const isInk = (x: number, y: number) =>
      y % 23 > 9 && y % 23 !== 15 && x < (y % 7) * 15 && (x * 7 + y * 13) % 5 === 0;
    const result = print(encodeRaster(toBitmap(pixels(width, height, isInk), width, height)));
    const expected = new Set<string>();
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) if (isInk(x, y)) expected.add(`${x},${y}`);
    expect(result.ink).toEqual(expected);
    expect(result.height).toBe(height);
  });

  it("sends blank gaps one byte wide and trims bands to their ink", () => {
    const isInk = (x: number, y: number) => (y < 10 && x < 20) || (y >= 30 && y < 40);
    const { bands } = print(encodeRaster(toBitmap(pixels(576, 45, isInk), 576, 45)));
    expect(bands).toEqual([
      { width: 3, rows: 10 },
      { width: 1, rows: 20 },
      { width: 72, rows: 10 },
      { width: 1, rows: 5 },
    ]);
  });

  it("keeps short gaps inside one band", () => {
    const { bands } = print(
      encodeRaster(
        toBitmap(
          pixels(16, 12, (_, y) => y < 5 || y > 7),
          16,
          12,
        ),
      ),
    );
    expect(bands).toEqual([{ width: 2, rows: 12 }]);
  });

  it("stores the receipt in the printer before printing it", () => {
    const isInk = (x: number, y: number) => x < 12 && y % 20 < 10;
    const full = encodeReceipt(toBitmap(pixels(576, 100, isInk), 576, 100), "buffered");
    // Reset, then the slowest print speed, before any image data.
    expect([...full.subarray(0, 9)]).toEqual([0x1b, 0x40, 0x1d, 0x28, 0x4b, 2, 0, 50, 1]);
    const job = full.subarray(9);
    const length = 10 + 2 * 100;
    expect([...job.subarray(0, 15)]).toEqual([
      0x1d,
      0x28,
      0x4c,
      length,
      0,
      48,
      112,
      48,
      1,
      1,
      49,
      16,
      0,
      100,
      0,
    ]);
    expect([...job.subarray(15, 17)]).toEqual([0xff, 0xf0]);
    expect([...job.subarray(15 + 200)]).toEqual([
      0x1d, 0x28, 0x4c, 2, 0, 48, 50, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x00,
    ]);
  });

  it("splits long buffered receipts at blank rows without losing any", () => {
    const height = 2000;
    const isInk = (_: number, y: number) => y % 20 < 12;
    const job = encodeReceipt(toBitmap(pixels(576, height, isInk), 576, height), "buffered");
    let offset = 9;
    let y = 0;
    while (job[offset] === 0x1d) {
      const length = job[offset + 3] + job[offset + 4] * 256;
      const rows = job[offset + 13] + job[offset + 14] * 256;
      expect(length).toBe(10 + 72 * rows);
      const data = job.subarray(offset + 15, offset + 15 + 72 * rows);
      const wrongRows = [];
      for (let row = 0; row < rows; row++, y++)
        if ((data[row * 72] === 0xff) !== isInk(0, y)) wrongRows.push(y);
      expect(wrongRows).toEqual([]);
      if (y < height) expect(isInk(0, y - 1)).toBe(false);
      offset += 5 + length + 7;
    }
    expect(y).toBe(height);
    expect(job.length - offset).toBe(6);
  });

  it("halves the rows and prints them double height in fast mode", () => {
    const job = encodeReceipt(
      toBitmap(
        pixels(8, 9, (_, y) => y % 2 === 1 || y === 8),
        8,
        9,
      ),
      "fast",
    );
    expect([...job.subarray(2, 10)]).toEqual([0x1d, 0x76, 0x30, 2, 1, 0, 5, 0]);
    expect([...job.subarray(10, 15)]).toEqual([255, 255, 255, 255, 255]);
  });
});

describe("sending print jobs", () => {
  const invoice = {} as Invoice;

  it("falls back to standard for unknown print modes", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", { getItem: () => "other" });
    expect(storedPrintMode()).toBe("standard");
    vi.stubGlobal("localStorage", { getItem: () => "buffered" });
    expect(storedPrintMode()).toBe("buffered");
    vi.unstubAllGlobals();
  });

  it("skips read-only characteristics and never interleaves two browser jobs", async () => {
    const sent: number[] = [];
    const readOnly = {
      properties: { write: false, writeWithoutResponse: false },
      writeValue: vi.fn(),
      writeValueWithoutResponse: vi.fn(),
    };
    const writable = {
      properties: { write: true, writeWithoutResponse: false },
      writeValueWithoutResponse: vi.fn(),
      writeValue: async (value: BufferSource) => {
        await Promise.resolve();
        sent.push(...(value as Uint8Array));
      },
    };
    const gatt = {
      connected: true,
      connect: async () => gatt,
      getPrimaryServices: async () => [{ getCharacteristics: async () => [readOnly, writable] }],
    };
    const printer = { id: "ble", name: "BLE", device: { id: "ble", gatt } };
    await Promise.all([
      printInvoice(printer, invoice, 14, 58, "standard"),
      printInvoice(printer, invoice, 14, 58, "standard"),
    ]);
    const half = sent.length / 2;
    expect(half).toBe(2 + 8 + 2 * 400 + 6);
    expect(sent.slice(0, half)).toEqual(sent.slice(half));
    expect(readOnly.writeValue).not.toHaveBeenCalled();
    expect(writable.writeValueWithoutResponse).not.toHaveBeenCalled();
  });

  it("still prints after an earlier job failed", async () => {
    const print = vi.fn().mockRejectedValueOnce(new Error("lost")).mockResolvedValue(true);
    vi.stubGlobal("window", { BusinessCentralNativePrinter: { print } });
    const printer = { id: "AA", name: "POS", native: true };
    await expect(printInvoice(printer, invoice, 14, 58, "buffered")).rejects.toThrow("lost");
    await expect(printInvoice(printer, invoice, 14, 58, "buffered")).resolves.toBeUndefined();
    vi.unstubAllGlobals();
  });
});

describe("text printing", () => {
  it("sends characters to the printer instead of an image", async () => {
    let sent = "";
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        BusinessCentralNativePrinter: {
          print: async (bytes: string) => {
            sent = atob(bytes);
            return true;
          },
        },
      },
    });
    const printer = { id: "AA:BB", name: "POS-58", native: true };

    await printInvoice(printer, {} as Invoice, 14, 58, "standard", "text");

    expect(sent).toContain("TOTAL 24\n");
    expect(sent).not.toContain("\x1dv0");
  });
});
