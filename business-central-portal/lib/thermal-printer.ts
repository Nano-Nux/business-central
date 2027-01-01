import { invoiceCanvas, invoiceTextBlocks } from "./invoice";
import type { Invoice, Shop } from "./types";

export type PrinterDevice = {
  id: string;
  name: string;
  device?: BluetoothDevice;
  native?: boolean;
};
let activePrinter: PrinterDevice | null = null;

export const DEFAULT_PRINTER_FONT_SIZE_PX = 14;
export const DEFAULT_PRINTER_PAPER_WIDTH_MM = 80;

const printableWidthPixels: Record<number, number> = {
  44: 288,
  58: 384,
  80: 576,
  110: 832,
  210: 1600,
};

export function printerPaperWidthPixels(paperWidthMm: number) {
  return printableWidthPixels[paperWidthMm] ?? printableWidthPixels[DEFAULT_PRINTER_PAPER_WIDTH_MM];
}

type PrinterSettingsShop = Pick<Shop, "id" | "address">;

// Paper width and font size belong to the printer beside this device. The value chosen
// here wins; the shop's saved value is only the default for a device with no choice yet.
function printerSetting(name: string, shop: PrinterSettingsShop | null | undefined, key: string) {
  return (
    (shop?.id ? localStorage.getItem(`bc.printer.${name}.${shop.id}`) : null) ??
    shop?.address?.[key] ??
    localStorage.getItem(`bc.printer.${name}`)
  );
}

function storePrinterSetting(name: string, value: number, shopId?: string) {
  localStorage.setItem(`bc.printer.${name}${shopId ? `.${shopId}` : ""}`, String(value));
}

export function storePrinterFontSizePx(value: number, shopId?: string) {
  storePrinterSetting("fontSizePx", value, shopId);
}

export function storePrinterPaperWidthMm(value: number, shopId?: string) {
  storePrinterSetting("paperWidthMm", value, shopId);
}

export function storedPrinterFontSizePx(shop?: PrinterSettingsShop | null) {
  if (typeof window === "undefined") return DEFAULT_PRINTER_FONT_SIZE_PX;
  const storedPixels = Number(printerSetting("fontSizePx", shop, "printer_font_size_px"));
  if (storedPixels >= 10 && storedPixels <= 24) return storedPixels;

  // Preserve the equivalent size for users who previously selected a percentage scale.
  const legacyScale = Number(localStorage.getItem("bc.printer.fontScale"));
  return legacyScale >= 0.8 && legacyScale <= 1.3
    ? Math.round(DEFAULT_PRINTER_FONT_SIZE_PX * legacyScale)
    : DEFAULT_PRINTER_FONT_SIZE_PX;
}

export function storedPrinterPaperWidthMm(shop?: PrinterSettingsShop | null) {
  if (typeof window === "undefined") return DEFAULT_PRINTER_PAPER_WIDTH_MM;
  const storedWidth = Number(printerSetting("paperWidthMm", shop, "printer_paper_width_mm"));
  return printableWidthPixels[storedWidth] ? storedWidth : DEFAULT_PRINTER_PAPER_WIDTH_MM;
}

/**
 * How receipt images are sent. Printers differ in what they support, so this is stored
 * per device rather than per shop:
 * - standard: rows print as they arrive; works on every ESC/POS image printer.
 * - buffered: the printer stores the receipt first, then prints it at a slow, steady speed.
 * - fast: half the vertical detail, for printers without buffered support.
 */
export type PrintMode = "standard" | "buffered" | "fast";
const PRINT_MODE_KEY = "bc.printer.printMode";

export function storedPrintMode(): PrintMode {
  if (typeof window === "undefined") return "standard";
  const stored = localStorage.getItem(PRINT_MODE_KEY);
  return stored === "buffered" || stored === "fast" ? stored : "standard";
}

export function storePrintMode(mode: PrintMode) {
  localStorage.setItem(PRINT_MODE_KEY, mode);
}

/**
 * What is sent to the printer, stored per device:
 * - image: the whole receipt as one picture; looks the same on every printer.
 * - text: English in the printer's own font, which is faster; other scripts as pictures.
 */
export type PrintType = "image" | "text";
const PRINT_TYPE_KEY = "bc.printer.printType";

export function storedPrintType(): PrintType {
  if (typeof window === "undefined") return "image";
  return localStorage.getItem(PRINT_TYPE_KEY) === "text" ? "text" : "image";
}

export function storePrintType(type: PrintType) {
  localStorage.setItem(PRINT_TYPE_KEY, type);
}

export function getActivePrinter() {
  return activePrinter;
}
type BluetoothRemoteGATTCharacteristic = {
  properties: { write: boolean; writeWithoutResponse: boolean };
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValue: (value: BufferSource) => Promise<void>;
};
type BluetoothRemoteGATTService = {
  getCharacteristics: () => Promise<BluetoothRemoteGATTCharacteristic[]>;
};
type BluetoothRemoteGATTServer = {
  connected: boolean;
  connect: () => Promise<BluetoothRemoteGATTServer>;
  getPrimaryServices: () => Promise<BluetoothRemoteGATTService[]>;
};
type BluetoothDevice = {
  id: string;
  name?: string;
  gatt?: BluetoothRemoteGATTServer;
};
type BluetoothAPI = {
  requestDevice: (options: {
    acceptAllDevices: boolean;
    optionalServices: (number | string)[];
  }) => Promise<BluetoothDevice>;
  getAvailability?: () => Promise<boolean>;
};
type NativePrinterBridge = {
  available: () => Promise<boolean>;
  scan: () => Promise<{ id: string; name: string }>;
  connect: (id: string) => Promise<boolean>;
  print: (bytes: string) => Promise<boolean>;
};

function nativePrinter() {
  return (window as Window & { BusinessCentralNativePrinter?: NativePrinterBridge })
    .BusinessCentralNativePrinter;
}

export function usingNativePrinterBridge() {
  return typeof window !== "undefined" && Boolean(nativePrinter());
}

function bluetooth() {
  return (navigator as Navigator & { bluetooth?: BluetoothAPI }).bluetooth;
}
export async function bluetoothAvailable() {
  const native = nativePrinter();
  if (native) return native.available();
  const api = bluetooth();
  if (!api) return false;
  return api.getAvailability ? api.getAvailability() : true;
}
export async function scanPrinter(): Promise<PrinterDevice> {
  const native = nativePrinter();
  if (native) {
    const selected = await native.scan();
    return { ...selected, native: true };
  }
  const api = bluetooth();
  if (!api)
    throw new Error(
      "Bluetooth printing requires Chrome or Edge on Android/Desktop in a secure HTTPS page.",
    );
  const device = await api.requestDevice({
    acceptAllDevices: true,
    optionalServices: [
      0x18f0,
      0xffe0,
      0xff00,
      "49535343-fe7d-4ae5-8fa9-9fafd205e455",
      "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
    ],
  });
  return { id: device.id, name: device.name || "Thermal printer", device };
}
export async function connectPrinter(printer: PrinterDevice) {
  if (printer.native) {
    const native = nativePrinter();
    if (!native) throw new Error("The native printer bridge is unavailable.");
    await native.connect(printer.id);
    activePrinter = printer;
    return printer;
  }
  if (!printer.device?.gatt)
    throw new Error("This device does not expose a Bluetooth GATT connection.");
  await printer.device.gatt.connect();
  activePrinter = printer;
  return printer;
}

// Blank gaps shorter than this stay inside the surrounding band, to avoid tiny commands.
const MIN_BLANK_ROWS = 4;

type Bitmap = {
  rows: Uint8Array;
  widthBytes: number;
  height: number;
  // Bytes needed to reach the rightmost ink in each row; 0 means the row is blank.
  inkBytes: Uint16Array;
};

/** Converts RGBA pixels to one bit per dot. */
export function toBitmap(data: Uint8ClampedArray, width: number, height: number): Bitmap {
  const widthBytes = Math.ceil(width / 8);
  const rows = new Uint8Array(widthBytes * height);
  const inkBytes = new Uint16Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const luminance = data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
      if (data[index + 3] > 30 && luminance < 160) {
        const xb = x >> 3;
        rows[y * widthBytes + xb] |= 0x80 >> (x & 7);
        inkBytes[y] = xb + 1;
      }
    }
  }
  return { rows, widthBytes, height, inkBytes };
}

/** Merges each pair of rows, keeping ink from both, so thin lines survive. */
function halveHeight({ rows, widthBytes, height, inkBytes }: Bitmap): Bitmap {
  const halfHeight = Math.ceil(height / 2);
  const half = {
    rows: new Uint8Array(widthBytes * halfHeight),
    widthBytes,
    height: halfHeight,
    inkBytes: new Uint16Array(halfHeight),
  };
  for (let y = 0; y < height; y++) {
    const target = y >> 1;
    half.inkBytes[target] = Math.max(half.inkBytes[target], inkBytes[y]);
    for (let xb = 0; xb < widthBytes; xb++)
      half.rows[target * widthBytes + xb] |= rows[y * widthBytes + xb];
  }
  return half;
}

function copyRows(bitmap: Bitmap, start: number, end: number, width: number) {
  const output = new Uint8Array(width * (end - start));
  for (let y = start; y < end; y++) {
    const row = y * bitmap.widthBytes;
    output.set(bitmap.rows.subarray(row, row + width), (y - start) * width);
  }
  return output;
}

function concatBytes(parts: ArrayLike<number>[]) {
  const output = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/**
 * Encodes a bitmap as consecutive GS v 0 raster bands.
 *
 * Printers print raster rows as they arrive, so when Bluetooth delivers rows slower
 * than the head prints them the motor stops and starts, which is heard as stuttering.
 * To keep the head fed, each band is only as wide as its rightmost ink, and blank gaps
 * are sent one byte wide. The printed image is identical to a single full-width raster.
 */
export function encodeRaster(bitmap: Bitmap, doubleHeight = false) {
  const { height, inkBytes } = bitmap;
  const bands: { start: number; end: number; width: number; blank: boolean }[] = [];
  for (let start = 0; start < height;) {
    const blank = inkBytes[start] === 0;
    let end = start + 1;
    while (end < height && (inkBytes[end] === 0) === blank) end++;
    const previous = bands.at(-1);
    const rowsWidth = blank ? 1 : Math.max(...inkBytes.subarray(start, end));
    // Merge short gaps, and the ink that follows them, into the band above.
    const mergeGap = blank && end - start < MIN_BLANK_ROWS;
    const followsMergedGap = !blank && previous !== undefined && !previous.blank;
    if (previous && (mergeGap || followsMergedGap)) {
      previous.end = end;
      previous.width = Math.max(previous.width, rowsWidth);
    } else {
      bands.push({ start, end, width: rowsWidth, blank });
    }
    start = end;
  }

  return concatBytes(
    bands.flatMap(({ start, end, width }) => {
      const rows = end - start;
      const mode = doubleHeight ? 2 : 0;
      return [
        [0x1d, 0x76, 0x30, mode, width & 255, width >> 8, rows & 255, rows >> 8],
        copyRows(bitmap, start, end, width),
      ];
    }),
  );
}

// GS ( L carries a 16-bit length covering ten parameter bytes plus the image.
const MAX_BUFFERED_BYTES = 0xffff - 10;
// Conservative image height per stored block; taller receipts are split at a blank row.
const MAX_BUFFERED_ROWS = 1600;

/**
 * Encodes a bitmap with GS ( L function 112 (store in the printer) followed by
 * function 50 (print what was stored), so printing starts only once a block has fully
 * arrived. Receipts normally fit in one block.
 */
export function encodeBuffered(bitmap: Bitmap) {
  const { height, inkBytes } = bitmap;
  const width = Math.max(
    1,
    inkBytes.reduce((widest, value) => Math.max(widest, value), 0),
  );
  const maxRows = Math.min(MAX_BUFFERED_ROWS, Math.floor(MAX_BUFFERED_BYTES / width));
  const parts: ArrayLike<number>[] = [];
  for (let start = 0; start < height;) {
    let end = Math.min(height, start + maxRows);
    if (end < height) {
      let split = end;
      while (split > start && inkBytes[split - 1] !== 0) split--;
      if (split > start) end = split;
    }
    const rows = end - start;
    const length = 10 + width * rows;
    const dots = width * 8;
    parts.push(
      [0x1d, 0x28, 0x4c, length & 255, length >> 8, 48, 112, 48, 1, 1, 49],
      [dots & 255, dots >> 8, rows & 255, rows >> 8],
      copyRows(bitmap, start, end, width),
      [0x1d, 0x28, 0x4c, 2, 0, 48, 50],
    );
    start = end;
  }
  return concatBytes(parts);
}

// GS ( K function 50 selects the print speed; level 1 is the slowest. A head that cannot
// keep up with a dense image pauses between rows, so a slower speed can print steadily.
// The ESC @ at the start of every job restores the printer's normal speed.
const SLOWEST_PRINT_SPEED = [0x1d, 0x28, 0x4b, 2, 0, 50, 1];

/** Builds the complete print job: reset, image, feed and cut. */
export function encodeReceipt(bitmap: Bitmap, mode: PrintMode) {
  const image =
    mode === "buffered"
      ? concatBytes([SLOWEST_PRINT_SPEED, encodeBuffered(bitmap)])
      : mode === "fast"
        ? encodeRaster(halveHeight(bitmap), true)
        : encodeRaster(bitmap);
  return printJob([image]);
}

function printJob(parts: ArrayLike<number>[]) {
  return concatBytes([[0x1b, 0x40], ...parts, [0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x00]]);
}

function canvasBitmap(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Could not read invoice image.");
  return toBitmap(
    ctx.getImageData(0, 0, canvas.width, canvas.height).data,
    canvas.width,
    canvas.height,
  );
}

async function textReceipt(invoice: Invoice, fontScale: number, width: number) {
  const encoder = new TextEncoder();
  const blocks = await invoiceTextBlocks(invoice, fontScale, width);
  return printJob(
    blocks.map((block) =>
      "canvas" in block
        ? encodeRaster(canvasBitmap(block.canvas))
        : // ESC E sets bold and GS ! double height; both are set for every line.
          concatBytes([
            [0x1b, 0x45, block.bold ? 1 : 0, 0x1d, 0x21, block.tall ? 1 : 0],
            encoder.encode(block.text),
            [0x0a],
          ]),
    ),
  );
}

function base64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function sendToBrowserPrinter(device: BluetoothDevice, bytes: Uint8Array) {
  const server = device.gatt?.connected ? device.gatt : await device.gatt?.connect();
  if (!server) throw new Error("Connect the printer first.");
  let characteristic: BluetoothRemoteGATTCharacteristic | undefined;
  for (const service of await server.getPrimaryServices()) {
    const values = await service.getCharacteristics();
    // Every characteristic object has write methods; only its properties say if they work.
    characteristic = values.find(
      ({ properties }) => properties.writeWithoutResponse || properties.write,
    );
    if (characteristic) break;
  }
  if (!characteristic) throw new Error("No writable ESC/POS characteristic was found.");
  const write =
    characteristic.properties.writeWithoutResponse && characteristic.writeValueWithoutResponse
      ? characteristic.writeValueWithoutResponse.bind(characteristic)
      : characteristic.writeValue.bind(characteristic);
  for (let offset = 0; offset < bytes.length; offset += 180)
    await write(bytes.slice(offset, offset + 180));
}

let lastJob: Promise<void> = Promise.resolve();

export async function printInvoice(
  printer: PrinterDevice,
  invoice: Invoice,
  fontSizePx = DEFAULT_PRINTER_FONT_SIZE_PX,
  paperWidthMm = DEFAULT_PRINTER_PAPER_WIDTH_MM,
  mode: PrintMode = storedPrintMode(),
  type: PrintType = storedPrintType(),
) {
  const fontScale = fontSizePx / DEFAULT_PRINTER_FONT_SIZE_PX;
  // The complete job is built before the first byte is sent.
  const width = printerPaperWidthPixels(paperWidthMm);
  const bytes =
    type === "text"
      ? await textReceipt(invoice, fontScale, width)
      : encodeReceipt(canvasBitmap(await invoiceCanvas(invoice, fontScale, width, 0)), mode);
  // Jobs run one at a time so two receipts never interleave on the printer.
  const job = lastJob.then(async () => {
    if (printer.native) {
      const native = nativePrinter();
      if (!native) throw new Error("The native printer bridge is unavailable.");
      await native.print(base64(bytes));
      return;
    }
    if (!printer.device) throw new Error("The Bluetooth printer is unavailable.");
    await sendToBrowserPrinter(printer.device, bytes);
  });
  lastJob = job.catch(() => undefined);
  return job;
}
