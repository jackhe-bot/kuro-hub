import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 12 * 1024 * 1024;
const MAX_DOCX_BLOCKS = 400;
const MAX_DOCX_TABLE_ROWS = 200;
const MAX_DOCX_TABLE_COLS = 30;
const MAX_XLSX_SHEETS = 10;
const MAX_XLSX_ROWS = 200;
const MAX_XLSX_COLS = 30;
const MAX_PPTX_SLIDES = 100;

/**
 * Decode standard XML named and numeric entities in a single pass.
 * Prevents double-decoding (e.g., `&amp;lt;` -> `&lt;`).
 */
export function decodeXmlEntities(input) {
  if (!input) return '';
  return String(input)
    .replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          const isHex = entity[1] === 'x' || entity[1] === 'X';
          const codePoint = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
          if (
            !Number.isFinite(codePoint) ||
            codePoint < 0 ||
            codePoint > 0x10ffff ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff)
          ) {
            return '';
          }
          return String.fromCodePoint(codePoint);
        }
      }
    })
    .replace(/\u0000/g, '');
}

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

function findEocdOffset(buffer) {
  const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= minOffset; offset--) {
    if (buffer.readUInt32LE(offset) !== EOCD_SIGNATURE) continue;
    const commentLen = buffer.readUInt16LE(offset + 20);
    if (offset + 22 + commentLen !== buffer.length) continue;
    const cdSize = buffer.readUInt32LE(offset + 12);
    const cdOffset = buffer.readUInt32LE(offset + 16);
    if (cdOffset + cdSize <= offset) {
      return offset;
    }
  }
  return -1;
}

/**
 * Minimal, safe ZIP reader supporting stored (0) and deflate (8) entries
 * with entry-count and uncompressed-byte zip-bomb guards.
 *
 * @param {Buffer|Uint8Array} inputBuffer
 * @param {object} [options]
 * @param {number} [options.maxEntries=200]
 * @param {number} [options.maxUncompressedBytes=12582912]
 * @param {(name: string) => boolean} [options.filter]
 * @returns {Map<string, Buffer>}
 */
export function extractZipEntries(
  inputBuffer,
  {
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxUncompressedBytes = DEFAULT_MAX_UNCOMPRESSED_BYTES,
    filter = null,
  } = {}
) {
  const buffer = toBuffer(inputBuffer);
  if (!buffer || buffer.length < 22) {
    throw new Error('Invalid ZIP buffer: too small');
  }

  const eocdOffset = findEocdOffset(buffer);
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP buffer: End-of-Central-Directory not found');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported');
  }

  const cdEnd = cdOffset + cdSize;
  if (cdOffset < 0 || cdEnd > eocdOffset || cdEnd > buffer.length) {
    throw new Error('Invalid ZIP buffer: Central Directory out of bounds');
  }

  const entries = new Map();
  let pos = cdOffset;
  let totalUncompressed = 0;
  let scanned = 0;
  const maxScan = Math.max(maxEntries * 25, 5000);

  for (let i = 0; i < totalEntries && pos < cdEnd; i++) {
    scanned++;
    if (scanned > maxScan) {
      throw new Error('ZIP central directory exceeds scan limit');
    }
    if (pos + 46 > cdEnd) {
      throw new Error('Truncated Central Directory entry');
    }
    if (buffer.readUInt32LE(pos) !== CD_SIGNATURE) {
      throw new Error('Invalid Central Directory signature');
    }

    const flags = buffer.readUInt16LE(pos + 8);
    const compressionMethod = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);

    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cdEnd) {
      throw new Error('Truncated Central Directory metadata');
    }

    const rawName = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const name = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    pos = nextPos;

    if (!name || name.endsWith('/')) continue;
    if (typeof filter === 'function' && !filter(name)) continue;

    if (entries.size >= maxEntries) {
      throw new Error(`ZIP exceeds maximum entry limit (${maxEntries})`);
    }
    if (flags & 0x0001) {
      throw new Error(`Encrypted ZIP entry is not supported: ${name}`);
    }

    if (localHeaderOffset + 30 > buffer.length) {
      throw new Error(`Local file header out of bounds for ${name}`);
    }
    if (buffer.readUInt32LE(localHeaderOffset) !== LOCAL_HEADER_SIGNATURE) {
      throw new Error(`Invalid Local File Header signature for ${name}`);
    }

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataStart < 0 || dataEnd > buffer.length || dataEnd < dataStart) {
      throw new Error(`Compressed payload out of bounds for ${name}`);
    }

    const remainingBytes = maxUncompressedBytes - totalUncompressed;
    if (uncompressedSize > remainingBytes) {
      throw new Error(`ZIP exceeds maximum uncompressed size (${maxUncompressedBytes} bytes)`);
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let content;
    if (compressionMethod === 0) {
      if (compressedSlice.length > remainingBytes) {
        throw new Error(`ZIP exceeds maximum uncompressed size (${maxUncompressedBytes} bytes)`);
      }
      content = Buffer.from(compressedSlice);
    } else if (compressionMethod === 8) {
      try {
        content = zlib.inflateRawSync(compressedSlice, { maxOutputLength: remainingBytes });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength/i.test(err.message))) {
          throw new Error(`ZIP exceeds maximum uncompressed size (${maxUncompressedBytes} bytes)`);
        }
        throw new Error(`Failed to inflate ZIP entry ${name}: ${err?.message || 'corrupt stream'}`);
      }
    } else {
      throw new Error(`Unsupported ZIP compression method ${compressionMethod} for ${name}`);
    }

    totalUncompressed += content.length;
    if (totalUncompressed > maxUncompressedBytes) {
      throw new Error(`ZIP exceeds maximum uncompressed size (${maxUncompressedBytes} bytes)`);
    }

    entries.set(name, content);
  }

  return entries;
}

/**
 * Normalize file extension from explicit ext or filename.
 */
function normalizeExt(ext, filename) {
  let raw = typeof ext === 'string' ? ext.trim() : '';
  if (!raw && typeof filename === 'string') {
    const dotIdx = filename.lastIndexOf('.');
    if (dotIdx >= 0 && dotIdx < filename.length - 1) {
      raw = filename.slice(dotIdx + 1).trim();
    }
  }
  return raw.replace(/^\.+/, '').toLowerCase();
}

/**
 * Read an XML attribute value from a tag's attribute string.
 */
function getAttr(attrStr, attrName) {
  if (!attrStr) return '';
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = re.exec(attrStr);
  if (!match) return '';
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

/**
 * Depth-aware scanner that extracts top-level elements matching any tag name in `targetTags`.
 * Safely handles nested tags of the same name and self-closing tags.
 */
function extractTopLevelElements(xml, targetTags) {
  const results = [];
  if (!xml) return results;

  const tagSet = new Set(targetTags);
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;

    // Skip comments, CDATA, processing instructions, DOCTYPE
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const end = xml.indexOf('>', lt + 2);
      i = end < 0 ? len : end + 1;
      continue;
    }
    if (xml[lt + 1] === '/') {
      const end = xml.indexOf('>', lt + 2);
      i = end < 0 ? len : end + 1;
      continue;
    }

    // Read tag name
    let nameEnd = lt + 1;
    while (nameEnd < len && !/[\s/>]/.test(xml[nameEnd])) {
      nameEnd++;
    }
    const tagName = xml.slice(lt + 1, nameEnd);
    const gt = findTagClose(xml, nameEnd);
    if (gt < 0) break;

    const selfClosing = xml[gt - 1] === '/';
    const attrs = xml.slice(nameEnd, selfClosing ? gt - 1 : gt).trim();

    if (!tagSet.has(tagName)) {
      i = gt + 1;
      continue;
    }

    if (selfClosing) {
      results.push({ tag: tagName, attrs, inner: '' });
      i = gt + 1;
      continue;
    }

    // Find matching closing tag accounting for nesting of the same tagName
    let depth = 1;
    let cursor = gt + 1;
    let closeStart = -1;
    let closeEnd = -1;

    while (cursor < len && depth > 0) {
      const nextLt = xml.indexOf('<', cursor);
      if (nextLt < 0) break;

      if (xml.startsWith('<!--', nextLt)) {
        const end = xml.indexOf('-->', nextLt + 4);
        cursor = end < 0 ? len : end + 3;
        continue;
      }
      if (xml.startsWith('<![CDATA[', nextLt)) {
        const end = xml.indexOf(']]>', nextLt + 9);
        cursor = end < 0 ? len : end + 3;
        continue;
      }

      const isClose = xml[nextLt + 1] === '/';
      const tStart = isClose ? nextLt + 2 : nextLt + 1;
      let tEnd = tStart;
      while (tEnd < len && !/[\s/>]/.test(xml[tEnd])) {
        tEnd++;
      }
      const nextTag = xml.slice(tStart, tEnd);
      const nextGt = findTagClose(xml, tEnd);
      if (nextGt < 0) break;

      if (nextTag === tagName) {
        if (isClose) {
          depth--;
          if (depth === 0) {
            closeStart = nextLt;
            closeEnd = nextGt + 1;
          }
        } else if (xml[nextGt - 1] !== '/') {
          depth++;
        }
      }
      cursor = nextGt + 1;
    }

    if (closeStart >= 0) {
      results.push({ tag: tagName, attrs, inner: xml.slice(gt + 1, closeStart) });
      i = closeEnd;
    } else {
      results.push({ tag: tagName, attrs, inner: xml.slice(gt + 1) });
      i = len;
    }
  }

  return results;
}

/**
 * Find the closing `>` of an XML tag, respecting quoted attribute values.
 */
function findTagClose(xml, start) {
  let quote = '';
  for (let i = start; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/* =========================== DOCX PARSER =========================== */

function detectHeadingLevel(pXml) {
  const styleMatch = /<w:pStyle\b([^>]*)\/?>/.exec(pXml);
  if (!styleMatch) return 0;
  const val = getAttr(styleMatch[1], 'w:val') || getAttr(styleMatch[1], 'val');
  if (!val) return 0;

  const trimmed = val.trim();
  const enMatch = /^heading\s*([1-9])$/i.exec(trimmed);
  if (enMatch) {
    return Math.min(4, Number.parseInt(enMatch[1], 10));
  }
  if (/^title$/i.test(trimmed)) return 1;
  if (/^subtitle$/i.test(trimmed)) return 2;

  const zhMatch = /^标题\s*([1-9])?$/.exec(trimmed);
  if (zhMatch) {
    return zhMatch[1] ? Math.min(4, Number.parseInt(zhMatch[1], 10)) : 1;
  }

  return 0;
}

function extractDocxParagraphText(pXml) {
  if (!pXml) return '';
  // Remove deleted revisions so tracked deletions don't pollute preview text
  const cleaned = pXml.replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/g, '');
  const parts = [];
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(?:br|cr)\b[^>]*\/?>|<w:tab\b[^>]*\/?>/g;
  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match[1] !== undefined) {
      parts.push(decodeXmlEntities(match[1]));
    } else if (match[0].startsWith('<w:tab')) {
      parts.push('\t');
    } else {
      parts.push('\n');
    }
  }
  return parts.join('');
}

function parseDocx(entries) {
  const docBuf = entries.get('word/document.xml');
  if (!docBuf) {
    return { ok: false, error: 'Missing word/document.xml in DOCX archive' };
  }

  const xml = docBuf.toString('utf8');
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(xml);
  const bodyXml = bodyMatch ? bodyMatch[1] : xml;

  const topElements = extractTopLevelElements(bodyXml, ['w:p', 'w:tbl']);
  const blocks = [];
  let truncated = false;

  for (const el of topElements) {
    if (blocks.length >= MAX_DOCX_BLOCKS) {
      truncated = true;
      break;
    }

    if (el.tag === 'w:p') {
      const rawText = extractDocxParagraphText(el.inner);
      const text = rawText.trim();
      if (!text) continue;

      const level = detectHeadingLevel(el.inner);
      if (level > 0) {
        blocks.push({ type: 'heading', level, text });
      } else {
        blocks.push({ type: 'paragraph', text });
      }
    } else if (el.tag === 'w:tbl') {
      const trElements = extractTopLevelElements(el.inner, ['w:tr']);
      const rows = [];

      for (const tr of trElements) {
        if (rows.length >= MAX_DOCX_TABLE_ROWS) {
          truncated = true;
          break;
        }
        const tcElements = extractTopLevelElements(tr.inner, ['w:tc']);
        const row = [];
        for (const tc of tcElements) {
          if (row.length >= MAX_DOCX_TABLE_COLS) {
            truncated = true;
            break;
          }
          const cellParagraphs = extractTopLevelElements(tc.inner, ['w:p'])
            .map((p) => extractDocxParagraphText(p.inner).trim())
            .filter(Boolean);
          row.push(cellParagraphs.join('\n'));
        }
        if (row.length > 0) {
          rows.push(row);
        }
      }

      if (rows.length > 0) {
        blocks.push({ type: 'table', rows });
      }
    }
  }

  return { ok: true, kind: 'docx', blocks, truncated };
}

/* =========================== XLSX PARSER =========================== */

function colLettersToIndex(letters) {
  let idx = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    idx = idx * 26 + (code - 64);
  }
  return idx - 1;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const siElements = extractTopLevelElements(xml, ['si']);
  return siElements.map((si) => {
    // Strip phonetic runs <rPh>...</rPh>
    const cleaned = si.inner.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
    const parts = [];
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let m;
    while ((m = tRe.exec(cleaned)) !== null) {
      parts.push(decodeXmlEntities(m[1]));
    }
    return parts.join('');
  });
}

function parseWorkbookRels(xml) {
  const map = new Map();
  if (!xml) return map;
  const relRe = /<Relationship\b([^>]*)\/?>/g;
  let m;
  while ((m = relRe.exec(xml)) !== null) {
    const id = getAttr(m[1], 'Id');
    const target = getAttr(m[1], 'Target');
    if (id && target) {
      const normalized = target
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      const fullPath = normalized.startsWith('xl/') ? normalized : `xl/${normalized}`;
      map.set(id, fullPath);
    }
  }
  return map;
}

function parseWorksheet(xml, sharedStrings) {
  const sheetDataMatch = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml);
  const dataXml = sheetDataMatch ? sheetDataMatch[1] : xml;

  const rowElements = extractTopLevelElements(dataXml, ['row']);
  const totalRows = rowElements.length;
  let truncated = totalRows > MAX_XLSX_ROWS;
  const rows = [];
  let maxColInSheet = 0;

  const rowLimit = Math.min(totalRows, MAX_XLSX_ROWS);
  for (let r = 0; r < rowLimit; r++) {
    const rowEl = rowElements[r];
    const cellElements = extractTopLevelElements(rowEl.inner, ['c']);
    const rowArr = [];
    let lastColIdx = -1;

    for (const cellEl of cellElements) {
      const ref = getAttr(cellEl.attrs, 'r');
      const cellType = getAttr(cellEl.attrs, 't');

      let colIdx = lastColIdx + 1;
      if (ref) {
        const colMatch = /^([A-Za-z]+)\d*$/.exec(ref.trim());
        if (colMatch) {
          const parsedIdx = colLettersToIndex(colMatch[1]);
          if (parsedIdx >= 0) {
            colIdx = parsedIdx;
          }
        }
      }
      lastColIdx = colIdx;

      if (colIdx >= MAX_XLSX_COLS) {
        truncated = true;
        continue;
      }

      let value = '';
      if (cellType === 's') {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cellEl.inner);
        if (vMatch) {
          const ssIdx = Number.parseInt(vMatch[1].trim(), 10);
          if (Number.isFinite(ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.length) {
            value = sharedStrings[ssIdx];
          }
        }
      } else if (cellType === 'inlineStr') {
        const parts = [];
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(cellEl.inner)) !== null) {
          parts.push(decodeXmlEntities(tm[1]));
        }
        value = parts.join('');
      } else if (cellType === 'b') {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cellEl.inner);
        if (vMatch) {
          value = vMatch[1].trim() === '1' ? 'TRUE' : 'FALSE';
        }
      } else {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cellEl.inner);
        if (vMatch) {
          value = decodeXmlEntities(vMatch[1]);
        }
      }

      while (rowArr.length < colIdx) {
        rowArr.push('');
      }
      rowArr[colIdx] = value;
      if (colIdx + 1 > maxColInSheet) {
        maxColInSheet = colIdx + 1;
      }
    }

    rows.push(rowArr);
  }

  // Pad rows to uniform column width for clean tabular rendering
  for (const row of rows) {
    while (row.length < maxColInSheet) {
      row.push('');
    }
  }

  return { rows, totalRows, truncated };
}

function parseXlsx(entries) {
  const ssBuf = entries.get('xl/sharedStrings.xml');
  const sharedStrings = ssBuf ? parseSharedStrings(ssBuf.toString('utf8')) : [];

  const relsBuf = entries.get('xl/_rels/workbook.xml.rels');
  const relsMap = relsBuf ? parseWorkbookRels(relsBuf.toString('utf8')) : new Map();

  const wbBuf = entries.get('xl/workbook.xml');
  const sheetDefs = [];

  if (wbBuf) {
    const wbXml = wbBuf.toString('utf8');
    const sheetRe = /<sheet\b([^>]*)\/?>/g;
    let m;
    let idx = 0;
    while ((m = sheetRe.exec(wbXml)) !== null) {
      idx++;
      const name = getAttr(m[1], 'name') || `Sheet${idx}`;
      const rId = getAttr(m[1], 'r:id') || getAttr(m[1], 'id');
      let path = (rId && relsMap.get(rId)) || `xl/worksheets/sheet${idx}.xml`;
      if (!entries.has(path)) {
        path = `xl/worksheets/sheet${idx}.xml`;
      }
      sheetDefs.push({ name, path });
    }
  }

  // Fallback: discover xl/worksheets/sheetN.xml directly if workbook.xml is absent or yielded nothing
  if (sheetDefs.length === 0) {
    const discovered = [];
    for (const key of entries.keys()) {
      const m = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(key);
      if (m) {
        discovered.push({ num: Number.parseInt(m[1], 10), path: key });
      }
    }
    discovered.sort((a, b) => a.num - b.num);
    for (const item of discovered) {
      sheetDefs.push({ name: `Sheet${item.num}`, path: item.path });
    }
  }

  if (sheetDefs.length === 0) {
    return { ok: false, error: 'No worksheets found in XLSX archive' };
  }

  const sheets = [];
  for (const def of sheetDefs.slice(0, MAX_XLSX_SHEETS)) {
    const sheetBuf = entries.get(def.path);
    if (!sheetBuf) continue;
    const parsed = parseWorksheet(sheetBuf.toString('utf8'), sharedStrings);
    sheets.push({
      name: def.name,
      rows: parsed.rows,
      totalRows: parsed.totalRows,
      truncated: parsed.truncated,
    });
  }

  if (sheets.length === 0) {
    return { ok: false, error: 'No readable worksheet XML found in XLSX archive' };
  }

  return { ok: true, kind: 'xlsx', sheets };
}

/* =========================== PPTX PARSER =========================== */

function extractPptxParagraphText(pXml) {
  if (!pXml) return '';
  const parts = [];
  const tokenRe = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/?>|<a:tab\b[^>]*\/?>/g;
  let m;
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) {
      parts.push(decodeXmlEntities(m[1]));
    } else if (m[0].startsWith('<a:tab')) {
      parts.push('\t');
    } else {
      parts.push('\n');
    }
  }
  return parts.join('').trim();
}

function parsePptx(entries) {
  const slideEntries = [];
  for (const [name, buf] of entries.entries()) {
    const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
    if (m) {
      slideEntries.push({
        index: Number.parseInt(m[1], 10),
        buf,
      });
    }
  }

  slideEntries.sort((a, b) => a.index - b.index);

  if (slideEntries.length === 0) {
    return { ok: false, error: 'No slides found in PPTX archive' };
  }

  const slides = [];
  for (const item of slideEntries.slice(0, MAX_PPTX_SLIDES)) {
    const xml = item.buf.toString('utf8');
    const pElements = extractTopLevelElements(xml, ['a:p']);
    const paragraphs = [];
    for (const p of pElements) {
      const text = extractPptxParagraphText(p.inner);
      if (text) {
        paragraphs.push(text);
      }
    }
    slides.push({
      index: item.index,
      title: paragraphs[0] || '',
      lines: paragraphs.slice(1),
    });
  }

  return { ok: true, kind: 'pptx', slides };
}

/* =========================== PUBLIC API =========================== */

function getEntryFilter(kind) {
  if (kind === 'docx') {
    return (name) => name === 'word/document.xml';
  }
  if (kind === 'xlsx') {
    return (name) =>
      name === 'xl/sharedStrings.xml' ||
      name === 'xl/workbook.xml' ||
      name === 'xl/_rels/workbook.xml.rels' ||
      /^xl\/worksheets\/[^/]+\.xml$/i.test(name);
  }
  if (kind === 'pptx') {
    return (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name);
  }
  return null;
}

/**
 * Parse an Office Open XML buffer (.docx, .xlsx, .pptx) into structured, XSS-safe preview data.
 * Never throws unhandled exceptions; returns `{ ok: false, error }` on failure.
 *
 * @param {Buffer|Uint8Array} buffer
 * @param {object} [options]
 * @param {string} [options.ext='']
 * @param {string} [options.filename='']
 */
export function parseOfficePreview(buffer, { ext = '', filename = '' } = {}) {
  try {
    const kind = normalizeExt(ext, filename);
    if (kind !== 'docx' && kind !== 'xlsx' && kind !== 'pptx') {
      return {
        ok: false,
        error: `Unsupported office format: ${kind || '(empty)'}`,
      };
    }

    const buf = toBuffer(buffer);
    if (!buf || buf.length < 22) {
      return { ok: false, error: 'Invalid or empty office file buffer' };
    }

    const entries = extractZipEntries(buf, {
      filter: getEntryFilter(kind),
    });

    if (kind === 'docx') return parseDocx(entries);
    if (kind === 'xlsx') return parseXlsx(entries);
    return parsePptx(entries);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err || 'Failed to parse office document'),
    };
  }
}
