export type SerializedUnit = {
  asset_tag: string;
  serial_number: string;
  barcode?: string;
};

/** One unit per line: asset tag, serial number, optional barcode. */
export function parseSerializedUnits(text: string, trackSerials: boolean): SerializedUnit[] {
  const units = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const values = line.split(",").map((value) => value.trim());
      if (values.length > 3)
        throw new Error("Use asset tag, serial number and optional barcode on each line.");
      const unit = {
        asset_tag: values[0],
        serial_number: values[1] || (trackSerials && values.length === 1 ? values[0] : ""),
        barcode: values[2] || undefined,
      };
      if (!unit.asset_tag && !unit.barcode)
        throw new Error("Each unit needs an asset tag or barcode.");
      if (trackSerials && !unit.serial_number) throw new Error("Each unit needs a serial number.");
      if (values.some((value) => value.length > 255))
        throw new Error("Each value on a unit line is limited to 255 characters.");
      return unit;
    });
  if (units.length === 0 || units.length > 500) throw new Error("Enter between 1 and 500 units.");
  for (const key of ["asset_tag", "serial_number", "barcode"] as const) {
    const values = units.map((unit) => unit[key]?.toLowerCase()).filter(Boolean);
    if (new Set(values).size !== values.length)
      throw new Error("Asset tags, serial numbers and barcodes must identify distinct units.");
  }
  return units;
}
