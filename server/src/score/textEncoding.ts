/**
 * Shared text encoding detection & decoding utilities for uploaded score filenames,
 * MIDI meta strings (trackName / header.name), and MusicXML / MXL XML payloads.
 *
 * Uses Node.js built-in full-ICU TextDecoder (zero external dependencies) with
 * joint file-level scoring across UTF-8, UTF-16, Big5, GB18030/GBK, Shift_JIS,
 * and Windows-1252.
 */

export type LegacyEncoding = 'gb18030' | 'big5' | 'shift_jis' | 'windows-1252';

const LEGACY_CANDIDATES: readonly LegacyEncoding[] = [
  'gb18030',
  'big5',
  'shift_jis',
  'windows-1252',
];

const XML_ENCODING_ALIASES: Record<string, string> = {
  'utf-8': 'utf-8',
  utf8: 'utf-8',
  'utf-16': 'utf-16le',
  utf16: 'utf-16le',
  'utf-16le': 'utf-16le',
  utf16le: 'utf-16le',
  'utf-16be': 'utf-16be',
  utf16be: 'utf-16be',
  gb2312: 'gb18030',
  'gb_2312': 'gb18030',
  'gb_2312-80': 'gb18030',
  gbk: 'gb18030',
  'x-gbk': 'gb18030',
  gb18030: 'gb18030',
  cp936: 'gb18030',
  ms936: 'gb18030',
  'windows-936': 'gb18030',
  big5: 'big5',
  'big-5': 'big5',
  'big5-hkscs': 'big5',
  cp950: 'big5',
  ms950: 'big5',
  'windows-950': 'big5',
  shift_jis: 'shift_jis',
  'shift-jis': 'shift_jis',
  sjis: 'shift_jis',
  's-jis': 'shift_jis',
  cp932: 'shift_jis',
  ms932: 'shift_jis',
  'windows-31j': 'shift_jis',
  'windows-932': 'shift_jis',
  'euc-jp': 'euc-jp',
  eucjp: 'euc-jp',
  'euc-kr': 'euc-kr',
  euckr: 'euc-kr',
  cp949: 'euc-kr',
  'ks_c_5601-1987': 'euc-kr',
  'iso-8859-1': 'windows-1252',
  'iso8859-1': 'windows-1252',
  latin1: 'windows-1252',
  'latin-1': 'windows-1252',
  'windows-1252': 'windows-1252',
  cp1252: 'windows-1252',
};

const decoderCache = new Map<string, TextDecoder>();

function getDecoder(encoding: string, fatal: boolean): TextDecoder {
  const key = `${encoding}:${fatal ? '1' : '0'}`;
  let dec = decoderCache.get(key);
  if (!dec) {
    dec = new TextDecoder(encoding, { fatal });
    decoderCache.set(key, dec);
  }
  return dec;
}

function hasHighBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 0x80) return true;
  }
  return false;
}

function detectBomEncoding(bytes: Uint8Array): 'utf-8' | 'utf-16le' | 'utf-16be' | null {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'utf-8';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return 'utf-16le';
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return 'utf-16be';
  }
  return null;
}

function stripTrailingNullBytes(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0x00) {
    end--;
  }
  return end === bytes.length ? bytes : bytes.subarray(0, end);
}

function latin1StringToBytes(raw: string): Uint8Array {
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i) & 0xff;
  }
  return out;
}

function hasC1ControlOrReplacement(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x80 && code <= 0x9f) || code === 0xfffd) {
      return true;
    }
  }
  return false;
}

interface Utf8Inspection {
  text: string;
  threeOrFourByteCount: number;
  standardTwoByteCount: number;
  obscureTwoByteCount: number;
}

/**
 * Strictly decodes bytes as UTF-8 and classifies non-ASCII code points to distinguish
 * genuine UTF-8 (including CJK, Kana, Hangul, Latin accented, Greek, modern Cyrillic)
 * from accidental 2-byte legacy GBK/Big5 collisions (e.g. GBK "雪夜" -> "ѩҹ").
 */
function inspectStrictUtf8(bytes: Uint8Array): Utf8Inspection | null {
  let text: string;
  try {
    text = getDecoder('utf-8', true).decode(bytes);
  } catch {
    return null;
  }

  if (hasC1ControlOrReplacement(text)) {
    return null;
  }

  let threeOrFourByteCount = 0;
  let standardTwoByteCount = 0;
  let obscureTwoByteCount = 0;

  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) continue;
    if (cp >= 0x0800) {
      threeOrFourByteCount++;
    } else if (
      (cp >= 0x00c0 && cp <= 0x017f && cp !== 0x00d7 && cp !== 0x00f7) || // Latin-1 Supplement & Latin Extended-A
      cp === 0x00a9 ||
      cp === 0x00ae ||
      cp === 0x00b0 ||
      cp === 0x00b7 ||
      cp === 0x00ab ||
      cp === 0x00bb ||
      (cp >= 0x0391 && cp <= 0x03c9) || // Modern Greek
      (cp >= 0x0410 && cp <= 0x044f) || // Modern Cyrillic
      cp === 0x0401 ||
      cp === 0x0451
    ) {
      standardTwoByteCount++;
    } else {
      obscureTwoByteCount++;
    }
  }

  return {
    text,
    threeOrFourByteCount,
    standardTwoByteCount,
    obscureTwoByteCount,
  };
}

function isAsciiLetter(b: number): boolean {
  return (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
}

/**
 * Scores how likely a byte buffer belongs to a legacy CJK / Western encoding.
 * Higher score = stronger match; -Infinity = invalid byte sequence for this encoding.
 */
function scoreLegacyEncoding(bytes: Uint8Array, encoding: LegacyEncoding): number {
  let text: string;
  try {
    text = getDecoder(encoding, true).decode(bytes);
  } catch {
    return -Infinity;
  }

  let score = 0;

  if (encoding === 'gb18030') {
    for (let i = 0; i < bytes.length; ) {
      const b1 = bytes[i];
      if (b1 < 0x80) {
        score += b1 >= 0x20 && b1 <= 0x7e ? 0.5 : b1 === 0x09 || b1 === 0x0a || b1 === 0x0d ? 0 : -10;
        i += 1;
      } else if (i + 1 < bytes.length) {
        const b2 = bytes[i + 1];
        if (b1 >= 0xb0 && b1 <= 0xd7 && b2 >= 0xa1 && b2 <= 0xfe && !(b1 === 0xd7 && b2 >= 0xfa)) {
          score += 5; // GB2312 Level 1 (most common Simplified Chinese)
        } else if (b1 >= 0xd8 && b1 <= 0xf7 && b2 >= 0xa1 && b2 <= 0xfe) {
          score += 1.5; // GB2312 Level 2
        } else if (b1 >= 0xa1 && b1 <= 0xa3 && b2 >= 0xa1 && b2 <= 0xfe) {
          score += 2.5; // GB2312 punctuation & fullwidth ASCII
        } else if (b1 >= 0xa4 && b1 <= 0xa9 && b2 >= 0xa1 && b2 <= 0xfe) {
          score -= 3; // Kana/Greek/Cyrillic/Box-drawing in GB2312 (frequent Big5 collision)
        } else if (b1 >= 0xaa && b1 <= 0xaf && b2 >= 0xa1 && b2 <= 0xfe) {
          score -= 12; // User-defined / PUA
        } else if (b2 >= 0x40 && b2 <= 0xfe && b2 !== 0x7f) {
          score -= 2; // GBK extension (rare chars; frequent Big5/Shift_JIS misread)
        } else if (i + 3 < bytes.length) {
          score -= 6; // 4-byte GB18030
          i += 2;
        } else {
          return -Infinity;
        }
        i += 2;
      } else {
        return -Infinity;
      }
    }
  } else if (encoding === 'big5') {
    for (let i = 0; i < bytes.length; ) {
      const b1 = bytes[i];
      if (b1 < 0x80) {
        score += b1 >= 0x20 && b1 <= 0x7e ? 0.5 : b1 === 0x09 || b1 === 0x0a || b1 === 0x0d ? 0 : -10;
        i += 1;
      } else if (i + 1 < bytes.length) {
        const b2 = bytes[i + 1];
        const validTrail = (b2 >= 0x40 && b2 <= 0x7e) || (b2 >= 0xa1 && b2 <= 0xfe);
        if (!validTrail) return -Infinity;
        if (b1 >= 0xa4 && b1 <= 0xc6 && !(b1 === 0xc6 && b2 >= 0x7f)) {
          score += 5; // Big5 Level 1 (most common Traditional Chinese)
        } else if (b1 >= 0xa1 && b1 <= 0xa3) {
          score += 2.5; // Big5 symbols & punctuation
        } else if (b1 >= 0xc9 && b1 <= 0xf9 && !(b1 === 0xf9 && b2 > 0xd5)) {
          score += 0.5; // Big5 Level 2 (rare characters)
        } else {
          score -= 12; // User-defined / PUA (0x81-0xA0, 0xC6A1-0xC8FE, 0xFA-0xFE)
        }
        i += 2;
      } else {
        return -Infinity;
      }
    }
  } else if (encoding === 'shift_jis') {
    for (let i = 0; i < bytes.length; ) {
      const b1 = bytes[i];
      if (b1 < 0x80) {
        score += b1 >= 0x20 && b1 <= 0x7e ? 0.5 : b1 === 0x09 || b1 === 0x0a || b1 === 0x0d ? 0 : -10;
        i += 1;
      } else if (b1 >= 0xa1 && b1 <= 0xdf) {
        score -= 5; // Halfwidth Katakana (very strong Big5/GBK collision signal)
        i += 1;
      } else if (i + 1 < bytes.length) {
        const b2 = bytes[i + 1];
        if (b1 === 0x82 && b2 >= 0x9f && b2 <= 0xf1) {
          score += 6; // Fullwidth Hiragana
        } else if (b1 === 0x83 && b2 >= 0x40 && b2 <= 0x96) {
          score += 6; // Fullwidth Katakana
        } else if (b1 === 0x81 && b2 >= 0x40 && b2 <= 0xac) {
          score += 3; // Japanese punctuation (including prolonged sound mark ー 0x815B)
        } else if ((b1 >= 0x88 && b1 <= 0x97) || (b1 === 0x98 && b2 <= 0x72)) {
          score += 4.5; // JIS X 0208 Level 1 Kanji
        } else if (b1 >= 0x98 && b1 <= 0xea) {
          score += 1; // JIS X 0208 Level 2 Kanji
        } else {
          score -= 8;
        }
        i += 2;
      } else {
        return -Infinity;
      }
    }
  } else if (encoding === 'windows-1252') {
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b < 0x80) {
        score += b >= 0x20 && b <= 0x7e ? 0.5 : b === 0x09 || b === 0x0a || b === 0x0d ? 0 : -10;
      } else if (
        (b >= 0xc0 && b <= 0xff && b !== 0xd7 && b !== 0xf7) ||
        b === 0xa9 ||
        b === 0xae ||
        b === 0x92 ||
        b === 0x93 ||
        b === 0x94 ||
        b === 0x96 ||
        b === 0x97
      ) {
        const prevLetter = i > 0 && isAsciiLetter(bytes[i - 1]);
        const nextLetter = i + 1 < bytes.length && isAsciiLetter(bytes[i + 1]);
        score += prevLetter || nextLetter ? 3.5 : 0.2;
      } else {
        score -= 4;
      }
    }
  }

  // Universal Unicode sanity penalties (PUA, replacement chars, control chars)
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0xfffd) {
      score -= 50;
    } else if (cp >= 0xe000 && cp <= 0xf8ff) {
      score -= 15;
    } else if (
      (cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) ||
      (cp >= 0x7f && cp <= 0x9f)
    ) {
      score -= 15;
    }
  }

  return score;
}

function pickBestLegacyEncoding(samples: Uint8Array[]): LegacyEncoding {
  let bestEncoding: LegacyEncoding = 'windows-1252';
  let bestScore = -Infinity;

  for (const enc of LEGACY_CANDIDATES) {
    let total = 0;
    let validCount = 0;
    for (const sample of samples) {
      const s = scoreLegacyEncoding(sample, enc);
      if (s === -Infinity) {
        total -= 40;
      } else {
        total += s;
        validCount++;
      }
    }
    if (validCount > 0 && total > bestScore) {
      bestScore = total;
      bestEncoding = enc;
    }
  }

  return bestEncoding;
}

function decodeSingleWithEncoding(bytes: Uint8Array, encoding: string): string {
  try {
    return getDecoder(encoding, false).decode(bytes);
  } catch {
    return getDecoder('utf-8', false).decode(bytes);
  }
}

/**
 * Normalizes a decoded display label (title / track name / part name):
 * strips NUL bytes, replaces line breaks/tabs with single spaces, trims, and NFC-normalizes.
 */
export function cleanScoreLabel(text: string): string {
  return text
    .replace(/\0+/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .normalize('NFC');
}

/**
 * Truncates text by Unicode code points so surrogate pairs are never split in half.
 */
export function truncateGraphemeSafe(text: string, maxChars: number): string {
  if (maxChars <= 0 || !text) return '';
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(0, maxChars).join('');
}

/**
 * Decodes an uploaded filename safely:
 * - If the string already contains Unicode characters (> U+00FF), preserves it verbatim
 *   (preventing latin1 truncation bugs such as "中國.mid" -> "-\x0b.mid").
 * - If it is pure ASCII, returns it directly.
 * - If it contains Latin-1 high bytes (0x80..0xFF) from multipart header parsing,
 *   recovers the raw bytes and decodes as strict UTF-8 (with legacy CJK fallback).
 */
export function decodeOriginalFilename(rawName: string): string {
  if (!rawName) return '';

  let hasNonLatin1 = false;
  let hasHighLatin1 = false;
  for (let i = 0; i < rawName.length; i++) {
    const code = rawName.charCodeAt(i);
    if (code > 0xff) {
      hasNonLatin1 = true;
      break;
    }
    if (code >= 0x80) {
      hasHighLatin1 = true;
    }
  }

  if (hasNonLatin1) {
    return rawName.replace(/\0+/g, '').normalize('NFC');
  }
  if (!hasHighLatin1) {
    return rawName.replace(/\0+/g, '');
  }

  const bytes = stripTrailingNullBytes(latin1StringToBytes(rawName));
  const bom = detectBomEncoding(bytes);
  if (bom) {
    return decodeSingleWithEncoding(bytes, bom).replace(/\0+/g, '').normalize('NFC');
  }

  const utf8 = inspectStrictUtf8(bytes);
  if (utf8 && (utf8.threeOrFourByteCount > 0 || utf8.standardTwoByteCount > 0)) {
    return utf8.text.replace(/\0+/g, '').normalize('NFC');
  }

  const legacyEnc = pickBestLegacyEncoding([bytes]);
  if (utf8) {
    // Compare obscure 2-byte UTF-8 against legacy CJK score
    const legacyScore = scoreLegacyEncoding(bytes, legacyEnc);
    if (legacyEnc !== 'windows-1252' && legacyScore >= 4) {
      return decodeSingleWithEncoding(bytes, legacyEnc).replace(/\0+/g, '').normalize('NFC');
    }
    return utf8.text.replace(/\0+/g, '').normalize('NFC');
  }

  return decodeSingleWithEncoding(bytes, legacyEnc).replace(/\0+/g, '').normalize('NFC');
}

/**
 * Decodes a batch of MIDI meta strings (returned as Latin-1 by @tonejs/midi / midi-file)
 * using joint file-level encoding detection so short 2-char track names ("鋼琴", "左手")
 * benefit from the full file's character statistics.
 */
export function decodeMidiTextBatch(
  rawLatin1Strings: string[],
  extraSampleStrings: string[] = []
): string[] {
  const prepared = rawLatin1Strings.map((raw) => {
    if (!raw) return { raw, bytes: new Uint8Array(0), bom: null as 'utf-8' | 'utf-16le' | 'utf-16be' | null };
    const rawBytes = latin1StringToBytes(raw);
    const bom = detectBomEncoding(rawBytes);
    const bytes = bom === 'utf-16le' || bom === 'utf-16be' ? rawBytes : stripTrailingNullBytes(rawBytes);
    return { raw, bytes, bom };
  });

  const nonAsciiSamples: Uint8Array[] = [];
  for (const item of prepared) {
    if (!item.bom && hasHighBytes(item.bytes)) {
      nonAsciiSamples.push(item.bytes);
    }
  }
  for (const extra of extraSampleStrings) {
    if (!extra) continue;
    const rawBytes = latin1StringToBytes(extra);
    const bom = detectBomEncoding(rawBytes);
    const bytes = bom === 'utf-16le' || bom === 'utf-16be' ? rawBytes : stripTrailingNullBytes(rawBytes);
    if (!bom && hasHighBytes(bytes)) {
      nonAsciiSamples.push(bytes);
    }
  }

  // Determine the file-level encoding across all non-ASCII samples
  let fileEncoding: 'utf-8' | LegacyEncoding = 'utf-8';
  if (nonAsciiSamples.length > 0) {
    let allValidUtf8 = true;
    let totalThreeOrFourByte = 0;
    let totalStandardTwoByte = 0;
    let totalObscureTwoByte = 0;

    for (const sample of nonAsciiSamples) {
      const info = inspectStrictUtf8(sample);
      if (!info) {
        allValidUtf8 = false;
        break;
      }
      totalThreeOrFourByte += info.threeOrFourByteCount;
      totalStandardTwoByte += info.standardTwoByteCount;
      totalObscureTwoByte += info.obscureTwoByteCount;
    }

    if (allValidUtf8) {
      if (totalThreeOrFourByte > 0 || (totalStandardTwoByte > 0 && totalObscureTwoByte === 0)) {
        fileEncoding = 'utf-8';
      } else {
        // Rare edge case: all bytes happen to be valid 2-byte UTF-8 producing obscure symbols
        // (e.g. GBK "雪夜" -> Cyrillic "ѩҹ"). Prefer legacy CJK if it scores cleanly as common CJK.
        const bestLegacy = pickBestLegacyEncoding(nonAsciiSamples);
        const legacyTotal = nonAsciiSamples.reduce(
          (sum, sample) => sum + scoreLegacyEncoding(sample, bestLegacy),
          0
        );
        if (bestLegacy !== 'windows-1252' && legacyTotal >= nonAsciiSamples.length * 4) {
          fileEncoding = bestLegacy;
        } else {
          fileEncoding = 'utf-8';
        }
      }
    } else {
      fileEncoding = pickBestLegacyEncoding(nonAsciiSamples);
    }
  }

  return prepared.map((item) => {
    if (item.bytes.length === 0) return '';
    if (item.bom) {
      return cleanScoreLabel(decodeSingleWithEncoding(item.bytes, item.bom));
    }
    if (!hasHighBytes(item.bytes)) {
      return cleanScoreLabel(decodeSingleWithEncoding(item.bytes, 'utf-8'));
    }

    // Mixed-encoding tolerance: if a single track/title has explicit 3+ byte UTF-8 (e.g. CJK)
    // inside an otherwise legacy-encoded MIDI file, decode that individual field as UTF-8.
    if (fileEncoding !== 'utf-8') {
      const fieldUtf8 = inspectStrictUtf8(item.bytes);
      if (fieldUtf8 && fieldUtf8.threeOrFourByteCount > 0) {
        return cleanScoreLabel(fieldUtf8.text);
      }
    }

    return cleanScoreLabel(decodeSingleWithEncoding(item.bytes, fileEncoding));
  });
}

function extractNonAsciiLines(bytes: Uint8Array, maxSamples = 64): Uint8Array[] {
  const samples: Uint8Array[] = [];
  let lineStart = 0;
  let lineHasHigh = false;

  for (let i = 0; i <= bytes.length; i++) {
    const isEnd = i === bytes.length;
    const b = isEnd ? 0x0a : bytes[i];
    if (!isEnd && b >= 0x80) {
      lineHasHigh = true;
    }
    if (b === 0x0a || isEnd) {
      if (lineHasHigh && i > lineStart) {
        samples.push(bytes.subarray(lineStart, i));
        if (samples.length >= maxSamples) break;
      }
      lineStart = i + 1;
      lineHasHigh = false;
    }
  }
  return samples;
}

/**
 * Decodes an XML / MusicXML byte buffer into a UTF-16 JS string, supporting:
 * - UTF-8, UTF-16LE, UTF-16BE (with or without BOM)
 * - Declared XML prolog encodings (Big5, GBK, GB2312, GB18030, Shift_JIS, EUC-JP, EUC-KR, Latin-1/Win-1252)
 * - Automatic legacy CJK fallback when XML omits or mislabels its encoding
 */
export function decodeXmlBuffer(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';

  // 1. Explicit BOM
  const bom = detectBomEncoding(bytes);
  if (bom === 'utf-16le' || bom === 'utf-16be') {
    return getDecoder(bom, false).decode(bytes);
  }
  if (bom === 'utf-8') {
    const utf8 = inspectStrictUtf8(bytes);
    if (utf8) return utf8.text;
  }

  // 2. BOM-less UTF-16 heuristic ("<?" or "<s" in UTF-16LE / UTF-16BE)
  if (bytes.length >= 4) {
    if (bytes[0] === 0x3c && bytes[1] === 0x00) {
      return getDecoder('utf-16le', false).decode(bytes);
    }
    if (bytes[0] === 0x00 && bytes[1] === 0x3c) {
      return getDecoder('utf-16be', false).decode(bytes);
    }
  }

  // 3. Pure ASCII fast path
  if (!hasHighBytes(bytes)) {
    return getDecoder('utf-8', false).decode(bytes);
  }

  // 4. Sniff XML prolog encoding declaration (first 256 ASCII bytes)
  const headLen = Math.min(256, bytes.length);
  let headerAscii = '';
  for (let i = 0; i < headLen; i++) {
    headerAscii += String.fromCharCode(bytes[i]);
  }
  const match = headerAscii.match(/<\?xml\b[^>]*\bencoding\s*=\s*["']([^"']+)["']/i);
  if (match && match[1]) {
    const rawEnc = match[1].trim().toLowerCase();
    const mapped = XML_ENCODING_ALIASES[rawEnc] ?? rawEnc;
    try {
      const decoded = getDecoder(mapped, true).decode(bytes);
      if (!hasC1ControlOrReplacement(decoded)) {
        return decoded;
      }
    } catch {
      // Mislabelled encoding header (e.g. declared UTF-8 with GBK/Big5 bytes): fall through
    }
  }

  // 5. Strict UTF-8 fallback
  const utf8 = inspectStrictUtf8(bytes);
  if (utf8) {
    return utf8.text;
  }

  // 6. Legacy CJK / Windows-1252 detection over non-ASCII lines
  const samples = extractNonAsciiLines(bytes);
  const bestLegacy = pickBestLegacyEncoding(samples.length > 0 ? samples : [bytes]);
  return decodeSingleWithEncoding(bytes, bestLegacy);
}
