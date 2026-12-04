/** Stored (uncompressed) zip archives for tests (copied from Zoer's backend/src/__tests__/helpers/zip-fixture.ts). */
export interface ZipFixtureEntry {
  name: string;
  data?: string | Uint8Array;
  mode?: number;
  declaredSize?: number;
}

export function zip(entries: ZipFixtureEntry[]) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = typeof entry.data === "string" || entry.data === undefined ? Buffer.from(entry.data ?? "") : Buffer.from(entry.data);
    let checksum = 0xffffffff;
    for (const byte of data) {
      checksum ^= byte;
      for (let bit = 0; bit < 8; bit++) checksum = (checksum >>> 1) ^ (0xedb88320 & -(checksum & 1));
    }
    checksum = (checksum ^ 0xffffffff) >>> 0;
    const size = entry.declaredSize ?? data.length;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    local.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, name);
    offset += localHeader.length + name.length + data.length;
  }
  const centralSize = central.reduce((sum, value) => sum + value.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

/** The same archive with a ZIP64-style end record (entry counts 0xffff), which packs must refuse. */
export function withZip64End(archive: Buffer) {
  const copy = Buffer.from(archive);
  const end = copy.length - 22;
  copy.writeUInt16LE(0xffff, end + 8);
  copy.writeUInt16LE(0xffff, end + 10);
  return copy;
}

/** Synthetic brand definitions and packs. Never use real brand packs in tests. */
export const definition = (id: string, name = id, extra: Record<string, unknown> = {}) => JSON.stringify({ id, name, version: "1.0", colours: { ink: "#112233" }, roles: { primary: "ink" }, ...extra });
export const pack = (id: string) => zip([{ name: "brand.json", data: definition(id) }, { name: "USE.md", data: "Identity rules are reference material." }]);

export const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
export const standalone = () => zip([
  { name: "brand.json", data: definition("firstform", "First Form", { colours: { ink: "#484848", paper: "#dfdfdf" } }) },
  { name: "USE.md", data: "Use the black logo on light backgrounds." },
  { name: "reference/logo-black.png", data: png },
]);
export const library = () => zip([
  { name: "repo/README.md", data: "unrelated" },
  { name: "repo/brands/a/brand.json", data: definition("a") },
  { name: "repo/brands/b/brand.json", data: definition("b") },
  { name: "repo/packs/c.zip", data: pack("c") },
]);
