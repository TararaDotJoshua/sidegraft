// Read-only access to an Electron asar archive.
//
// Layout: four little-endian uint32 values (4, header size, payload size, JSON length), the
// JSON index with padding, then the contents of all files. The header size counts from byte 8.
//
// An app update may replace or rewrite the archive at any moment, so nothing in it is trusted.
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fail } from "./errors.js";
import { sha256 } from "./hash.js";

const UPDATING = "If T3 Code is being updated, try again when the update is done.";
/** Far above anything real. They keep a damaged index from exhausting memory or the stack. */
const MAX_READ = 1024 ** 3;
const MAX_DEPTH = 100;
/** The four values before the index, in bytes. */
const PREFIX = 16;

const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;

/** Whether `name` is one path segment that is legal, and means the same, on macOS and Windows. */
export function isSafeName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255
    && !/[\u0000-\u001f<>:"/\\|?*]/.test(name)
    && !/[. ]$/.test(name) // Windows drops these; this covers "." and ".." too
    && !DEVICE.test(name);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isSize = (value) => Number.isSafeInteger(value) && value >= 0;

export async function openAsar(path) {
  const handle = await open(path, "r");
  try {
    return await readIndex(path, handle);
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readIndex(path, handle) {
  const { size: total } = await handle.stat();

  const readAt = async (position, length) => {
    if (length > MAX_READ) fail(`${path} is damaged: one part claims to be ${length} bytes. ${UPDATING}`);
    const data = Buffer.alloc(length);
    for (let done = 0; done < length;) {
      const { bytesRead } = await handle.read(data, done, length - done, position + done);
      if (!bytesRead) fail(`${path} ends early. ${UPDATING}`);
      done += bytesRead;
    }
    return data;
  };

  const prefix = await readAt(0, PREFIX);
  const word = (index) => prefix.readUInt32LE(index * 4);
  const headerSize = word(1);
  const jsonLength = word(3);
  // Bytes 8 to 16 belong to the header, so the payload is one value smaller and the JSON at least two.
  if (word(0) !== 4 || word(2) !== headerSize - 4 || jsonLength > headerSize - 8) fail(`${path} is not an asar archive. ${UPDATING}`);
  const start = 8 + headerSize;
  if (start > total) fail(`${path} ends early. ${UPDATING}`);

  const json = await readAt(PREFIX, jsonLength);
  const damaged = () => fail(`${path} is damaged: its index cannot be read. ${UPDATING}`);
  let index;
  try {
    index = JSON.parse(json.toString("utf8"));
  } catch {
    damaged();
  }
  if (!isObject(index?.files)) damaged();

  const lookup = (parts) => {
    let node = index;
    for (const part of parts) {
      if (!isObject(node?.files) || !Object.hasOwn(node.files, part)) return undefined;
      node = node.files[part];
    }
    return node;
  };

  const list = (parts) => {
    const found = [];
    const walk = (node, names) => {
      const where = [...parts, ...names].join("/");
      if (!isObject(node) || names.length > MAX_DEPTH) damaged();
      if (Object.hasOwn(node, "link")) fail(`${path} has a link at ${where}, which Sidegraft does not follow.`);
      if (!Object.hasOwn(node, "files")) {
        if (names.length) found.push([names.join("/"), node]);
        return;
      }
      if (!isObject(node.files)) damaged();
      const taken = new Set();
      for (const [name, child] of Object.entries(node.files)) {
        if (!isSafeName(name)) fail(`${path} has an unsafe file name in ${where || "its top folder"}: ${JSON.stringify(name)}.`);
        // On most Macs and on Windows these would be one file.
        if (taken.size === taken.add(name.toLowerCase()).size) fail(`${path} has two files called ${[where, name].filter(Boolean).join("/")}.`);
        walk(child, [...names, name]);
      }
    };
    const folder = lookup(parts);
    if (folder !== undefined) walk(folder, []);
    return found;
  };

  /** The bytes of one file. Electron keeps some files outside the archive, in a folder beside it. */
  const read = async (node, parts) => {
    const refuse = (problem) => fail(`${path}: ${parts.join("/")} ${problem}. ${UPDATING}`);
    if (!isObject(node) || Object.hasOwn(node, "files") || Object.hasOwn(node, "link")) refuse("is not a regular file");
    if (!parts.length || !parts.every(isSafeName)) refuse("has an unsafe name");
    const { size, offset, unpacked, integrity } = node;
    if (!isSize(size)) refuse("has an invalid size");

    let data;
    if (unpacked) {
      data = await readFile(join(`${path}.unpacked`, ...parts)).catch((error) => refuse(`cannot be read (${error.code})`));
      if (data.length !== size) refuse("has another size than the index says");
    } else {
      const position = typeof offset === "string" && /^\d{1,15}$/.test(offset) ? start + Number(offset) : Infinity;
      if (position + size > total) refuse("has an invalid position");
      data = await readAt(position, size);
    }
    if (integrity?.algorithm === "SHA256" && integrity.hash !== sha256(data)) refuse("does not match its checksum");
    return data;
  };

  // The index holds the hash of every file, so its own hash stands for all of them.
  return { id: sha256(json), lookup, list, read, close: () => handle.close() };
}
