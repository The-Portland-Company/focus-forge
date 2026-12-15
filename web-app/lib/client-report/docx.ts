import { inflateRawSync } from "zlib";

/**
 * Bounded plain-text extraction from a .docx, for the Client Report.
 *
 * A .docx is a zip. This is a small pure reader: it finds `word/document.xml`
 * through the zip central directory, inflates only that one entry with a hard
 * output cap, and pulls paragraph/list text out of the XML with string
 * operations. It never executes, renders or follows anything in the file (no
 * macros, no relationships, no external references, no images). Anything
 * unexpected returns null: callers then list the file by name only.
 */
export const DOCX_LIMITS = {
  /** Compressed file size. */
  maxCompressed: 5 * 1024 * 1024,
  /** Declared AND actual uncompressed size of document.xml (zip-bomb guard). */
  maxXml: 8 * 1024 * 1024,
  /** Entries in the central directory. */
  maxEntries: 2000,
  /** Characters of extracted text kept. */
  maxText: 40_000,
} as const;

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

function findEocd(buf: Buffer): number {
  // EOCD is within the last 22 + 65535 bytes.
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  return -1;
}

/** Returns the raw bytes of one zip entry, or null. Hard-capped. */
export function readZipEntry(buf: Buffer, wanted: string, maxOut: number, maxEntries: number): Buffer | null {
  if (buf.length < 22) return null;
  const eocd = findEocd(buf);
  if (eocd < 0) return null;
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total > maxEntries || cdOffset + cdSize > buf.length) return null;

  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CEN) return null;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen > buf.length) return null;
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted) continue;

    if ((flags & 1) !== 0) return null; // encrypted
    if (usize > maxOut || csize > buf.length) return null; // declared size too large
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== SIG_LOC) return null;
    const dataStart = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    if (dataStart + csize > buf.length) return null;
    const data = buf.subarray(dataStart, dataStart + csize);
    try {
      if (method === 0) return data.length <= maxOut ? Buffer.from(data) : null;
      if (method === 8) {
        // maxOutputLength is enforced while inflating, so a lying header cannot bomb us.
        return inflateRawSync(data, { maxOutputLength: maxOut });
      }
    } catch {
      return null;
    }
    return null;
  }
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 31 && code < 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const MAX_XML_TOKENS = 200_000;
const MAX_TEXT_CHARS = 400_000;

/**
 * document.xml to lines: one per paragraph, list items prefixed with "- ".
 * A single forward scan (indexOf only, no backtracking regexes), so hostile
 * input with thousands of unclosed tags costs time linear in its size, and a
 * token cap bounds the work regardless.
 */
export function docxXmlToText(xml: string): string {
  const lines: string[] = [];
  let text = "";
  let isList = false;
  let inPara = false;
  let total = 0;
  const flush = () => {
    const t = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/[ \t]+/g, " ").trim();
    if (!t) {
      if (lines.length && lines[lines.length - 1] !== "") lines.push("");
    } else {
      lines.push(isList ? `- ${t}` : t);
    }
    text = "";
    isList = false;
    inPara = false;
  };
  let i = 0;
  let tokens = 0;
  while (i < xml.length && tokens < MAX_XML_TOKENS && total < MAX_TEXT_CHARS) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    tokens++;
    i = gt + 1;
    const head = xml.slice(lt + 1, Math.min(gt, lt + 24));
    const selfClosing = xml.charCodeAt(gt - 1) === 47;
    const name = /^[^\s/>]*/.exec(head)![0];
    if (name === "w:p") {
      if (inPara) flush();
      if (selfClosing) {
        flush();
      } else {
        inPara = true;
      }
    } else if (name === "/w:p") {
      flush();
    } else if (name === "w:numPr") {
      isList = true;
    } else if (name === "w:t" && !selfClosing) {
      const end = xml.indexOf("</w:t>", i);
      if (end < 0) break;
      const piece = decodeXml(xml.slice(i, end));
      text += piece;
      total += piece.length;
      i = end + 6;
    } else if (name === "w:tab") {
      text += "\t";
    } else if (name === "w:br" || name === "w:cr") {
      text += " ";
    }
  }
  if (inPara) flush();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export interface ExtractedText {
  text: string;
  truncated: boolean;
}

export function extractDocxText(file: Buffer | Uint8Array | null | undefined): ExtractedText | null {
  if (!file) return null;
  const buf = Buffer.isBuffer(file) ? file : Buffer.from(file);
  if (buf.length === 0 || buf.length > DOCX_LIMITS.maxCompressed) return null;
  const xmlBytes = readZipEntry(buf, "word/document.xml", DOCX_LIMITS.maxXml, DOCX_LIMITS.maxEntries);
  if (!xmlBytes) return null;
  const text = docxXmlToText(xmlBytes.toString("utf8"));
  if (!text) return null;
  if (text.length <= DOCX_LIMITS.maxText) return { text, truncated: false };
  const cut = text.slice(0, DOCX_LIMITS.maxText);
  const nl = cut.lastIndexOf("\n");
  return { text: (nl > 1000 ? cut.slice(0, nl) : cut).trim(), truncated: true };
}
