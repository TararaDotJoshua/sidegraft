// A reader for ordinary zip files (stored or deflated), enough for GitHub release assets.
import zlib from "node:zlib"; // crc32 is missing before Node 20.15, so not a named import
import { fail } from "./errors.js";

const MAX_TOTAL = 128 * 1024 * 1024;

/** Every file in the zip as name -> bytes. */
export function unzip(buffer) {
  const bad = (what) => fail(`The downloaded zip is damaged (${what}).`);
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) bad("no directory");
  const files = new Map();
  let total = 0;
  let at = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) bad("bad directory entry");
    const method = buffer.readUInt16LE(at + 10);
    const checksum = buffer.readUInt32LE(at + 16);
    const packed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    if (name.startsWith("/") || name.includes("\\") || name.split("/").some((part) => part === ".." || part === "." || !part)) bad("unsafe file name");
    total += size;
    if (total > MAX_TOTAL) bad("too large");
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) bad("bad file entry");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + packed);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
      } catch {
        bad(`${name} does not unpack`);
      }
    } else bad("unknown compression");
    if (data.length !== size || (zlib.crc32 && zlib.crc32(data) !== checksum)) bad(`${name} is incomplete`);
    files.set(name, data);
  }
  return files;
}
