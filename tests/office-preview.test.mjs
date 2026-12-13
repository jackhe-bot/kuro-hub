import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  extractZipEntries,
  parseOfficePreview,
  decodeXmlEntities,
} from '../server/lib/office-preview.mjs';

/**
 * Build a minimal valid ZIP archive in memory.
 * @param {Array<{ name: string, content: string|Buffer, method?: 0|8, fakeUncompressedSize?: number }>} files
 */
function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawBuf = Buffer.isBuffer(file.content)
      ? file.content
      : Buffer.from(String(file.content), 'utf8');
    const method = file.method ?? 8;
    const compressedBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const uncompressedSize = file.fakeUncompressedSize ?? rawBuf.length;

    // Local File Header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(0, 14); // crc32 (unused by reader)
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, compressedBuf);

    // Central Directory File Header (46 bytes + name)
    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4); // version made by
    cdHeader.writeUInt16LE(20, 6); // version needed
    cdHeader.writeUInt16LE(0, 8); // flags
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt16LE(0, 12); // mod time
    cdHeader.writeUInt16LE(0, 14); // mod date
    cdHeader.writeUInt32LE(0, 16); // crc32
    cdHeader.writeUInt32LE(compressedBuf.length, 20);
    cdHeader.writeUInt32LE(uncompressedSize, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30); // extra len
    cdHeader.writeUInt16LE(0, 32); // comment len
    cdHeader.writeUInt16LE(0, 34); // disk start
    cdHeader.writeUInt16LE(0, 36); // internal attrs
    cdHeader.writeUInt32LE(0, 38); // external attrs
    cdHeader.writeUInt32LE(offset, 42); // local header offset

    centralParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const cdBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // cd start disk
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

test('decodeXmlEntities decodes named & numeric entities without double-decoding', () => {
  assert.equal(
    decodeXmlEntities('&lt;script&gt;alert(&quot;x&quot; &amp; &apos;y&apos;)&lt;/script&gt;'),
    '<script>alert("x" & \'y\')</script>'
  );
  assert.equal(decodeXmlEntities('&#65;&#x42;&#x4E2D;'), 'AB中');
  assert.equal(decodeXmlEntities('&amp;lt;stay-escaped&amp;gt;'), '&lt;stay-escaped&gt;');
});

test('extractZipEntries reads stored (0) and deflated (8) entries and enforces limits', () => {
  const zip = buildZip([
    { name: 'a.txt', content: 'hello stored', method: 0 },
    { name: 'dir/b.txt', content: 'hello deflated '.repeat(20), method: 8 },
  ]);

  const entries = extractZipEntries(zip);
  assert.equal(entries.size, 2);
  assert.equal(entries.get('a.txt').toString('utf8'), 'hello stored');
  assert.equal(entries.get('dir/b.txt').toString('utf8'), 'hello deflated '.repeat(20));

  assert.throws(
    () => extractZipEntries(zip, { maxEntries: 1 }),
    /maximum entry limit/i
  );

  assert.throws(
    () => extractZipEntries(zip, { maxUncompressedBytes: 50 }),
    /maximum uncompressed size/i
  );

  // Zip-bomb guard even when header lies about uncompressedSize
  const lyingBomb = buildZip([
    {
      name: 'bomb.txt',
      content: 'A'.repeat(2048),
      method: 8,
      fakeUncompressedSize: 10,
    },
  ]);
  assert.throws(
    () => extractZipEntries(lyingBomb, { maxUncompressedBytes: 128 }),
    /maximum uncompressed size/i
  );
});

test('parseOfficePreview parses DOCX headings, paragraphs, line breaks, tabs, entities, and tables', () => {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Project Overview</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="标题 2"/></w:pPr>
      <w:r><w:t>第二章</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Line 1 &amp; &lt;tag&gt;</w:t><w:br/><w:t>ColA</w:t><w:tab/><w:t>ColB &#x4E2D;</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Key</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Host</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>homenet</w:t></w:r></w:p><w:p><w:r><w:t>hub</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:t>   </w:t></w:r></w:p>
    <w:p><w:r><w:t>Footer note</w:t></w:r></w:p>
  </w:body>
</w:document>`;

  const docxBuf = buildZip([{ name: 'word/document.xml', content: documentXml, method: 8 }]);
  const result = parseOfficePreview(docxBuf, { filename: 'spec.DOCX' });

  assert.equal(result.ok, true);
  assert.equal(result.kind, 'docx');
  assert.equal(result.truncated, false);
  assert.deepEqual(result.blocks, [
    { type: 'heading', level: 1, text: 'Project Overview' },
    { type: 'heading', level: 2, text: '第二章' },
    { type: 'paragraph', text: 'Line 1 & <tag>\nColA\tColB 中' },
    {
      type: 'table',
      rows: [
        ['Key', 'Value'],
        ['Host', 'homenet\nhub'],
      ],
    },
    { type: 'paragraph', text: 'Footer note' },
  ]);
});

test('parseOfficePreview parses XLSX sharedStrings, inlineStr, sparse columns, multiple sheets, and row cap', () => {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="BigSheet" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Name</t></si>
  <si><r><t>Score </t></r><r><t>&amp; Rank</t></r></si>
  <si><t>Alice</t></si>
</sst>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="C1" t="s"><v>1</v></c>
      <c r="D1" t="inlineStr"><is><t>Inline &lt;ok&gt;</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>2</v></c>
      <c r="B2"><v>42.5</v></c>
      <c r="C2" t="b"><v>1</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const bigRows = [];
  for (let i = 1; i <= 205; i++) {
    bigRows.push(`<row r="${i}"><c r="A${i}"><v>${i}</v></c></row>`);
  }
  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${bigRows.join('')}</sheetData>
</worksheet>`;

  const xlsxBuf = buildZip([
    { name: 'xl/workbook.xml', content: workbookXml, method: 0 },
    { name: 'xl/sharedStrings.xml', content: sharedStringsXml, method: 8 },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml, method: 8 },
    { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml, method: 8 },
  ]);

  const result = parseOfficePreview(xlsxBuf, { ext: '.xlsx' });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'xlsx');
  assert.equal(result.sheets.length, 2);

  assert.deepEqual(result.sheets[0], {
    name: 'Summary',
    rows: [
      ['Name', '', 'Score & Rank', 'Inline <ok>'],
      ['Alice', '42.5', 'TRUE', ''],
    ],
    totalRows: 2,
    truncated: false,
  });

  assert.equal(result.sheets[1].name, 'BigSheet');
  assert.equal(result.sheets[1].totalRows, 205);
  assert.equal(result.sheets[1].rows.length, 200);
  assert.equal(result.sheets[1].truncated, true);
  assert.deepEqual(result.sheets[1].rows[0], ['1']);
  assert.deepEqual(result.sheets[1].rows[199], ['200']);
});

test('parseOfficePreview parses PPTX slides in numeric order with title and lines', () => {
  const makeSlide = (title, lines) => `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>${title}</a:t></a:r></a:p>
    ${lines.map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join('')}
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`;

  // Intentionally add out of order to verify numeric sorting (1, 2, 10)
  const pptxBuf = buildZip([
    { name: 'ppt/slides/slide10.xml', content: makeSlide('Slide Ten', ['Final &amp; Wrap-up']) },
    { name: 'ppt/slides/slide2.xml', content: makeSlide('Agenda', ['Point A', 'Point B']) },
    { name: 'ppt/slides/slide1.xml', content: makeSlide('Welcome', ['Intro line']) },
  ]);

  const result = parseOfficePreview(pptxBuf, { filename: 'deck.pptx' });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'pptx');
  assert.deepEqual(result.slides, [
    { index: 1, title: 'Welcome', lines: ['Intro line'] },
    { index: 2, title: 'Agenda', lines: ['Point A', 'Point B'] },
    { index: 10, title: 'Slide Ten', lines: ['Final & Wrap-up'] },
  ]);
});

test('parseOfficePreview safely handles unsupported extensions and malformed buffers without throwing', () => {
  const unsupported = parseOfficePreview(Buffer.from('hello'), { filename: 'notes.pdf' });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /unsupported/i);

  const empty = parseOfficePreview(Buffer.alloc(0), { ext: 'docx' });
  assert.equal(empty.ok, false);

  const nullInput = parseOfficePreview(null, { ext: 'xlsx' });
  assert.equal(nullInput.ok, false);

  const notZip = parseOfficePreview(Buffer.from('this is definitely not a zip archive at all!'), {
    ext: 'pptx',
  });
  assert.equal(notZip.ok, false);
  assert.match(notZip.error, /end-of-central-directory/i);

  const missingDocXml = parseOfficePreview(
    buildZip([{ name: 'other.xml', content: '<x/>', method: 0 }]),
    { ext: 'docx' }
  );
  assert.equal(missingDocXml.ok, false);
  assert.match(missingDocXml.error, /word\/document\.xml/i);

  // Corrupt deflated payload
  const validZip = buildZip([{ name: 'word/document.xml', content: '<w:document/>'.repeat(10), method: 8 }]);
  const corrupted = Buffer.from(validZip);
  // Flip bytes inside the local file payload (after 30 + nameLen)
  const payloadPos = 30 + 'word/document.xml'.length;
  corrupted[payloadPos] ^= 0xff;
  corrupted[payloadPos + 1] ^= 0xff;
  const corruptRes = parseOfficePreview(corrupted, { ext: 'docx' });
  assert.equal(corruptRes.ok, false);
  assert.match(corruptRes.error, /inflate/i);
});
