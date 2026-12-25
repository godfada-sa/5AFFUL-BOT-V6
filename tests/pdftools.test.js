require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const t = require('../commands/pdftools');

test('merge, split, rotate, watermark, lock, pictures and compress give real PDFs', async () => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const make = async (words) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const w of words) doc.addPage([300, 200]).drawText(w, { x: 20, y: 100, size: 20, font });
    return Buffer.from(await doc.save());
  };
  const text = async (b) => (await t.pdfToText(Buffer.from(b))).replace(/\s+/g, ' ');
  const pages = async (b) => (await PDFDocument.load(b)).getPageCount();
  const a = await make(['alpha', 'beta', 'gamma']);
  const merged = await t.mergeBuffers([a, await make(['delta'])]);
  assert.strictEqual(await pages(merged), 4);
  assert.match(await text(merged), /alpha beta gamma delta/);
  assert.match(await text(await t.extractPages(a, [1])), /^beta$/);
  assert.deepStrictEqual((await PDFDocument.load(await t.rotatePdf(a, 90))).getPages().map((p) => p.getRotation().angle), [90, 90, 90]);
  const marked = await t.watermarkPdf(a, 'MINE');
  assert.match(await text(marked), /MINE/);
  assert.match(await text(marked), /alpha/);
  const images = await t.renderPages(a, { scale: 1 });
  assert.strictEqual(images.length, 3);
  const png = images[0].buffer || images[0];
  assert.strictEqual(await pages(await t.imageToPdf(Buffer.from(png), 'page.png')), 1);
  assert.strictEqual(await pages(await t.compressPdf(a)), 3);
  assert.strictEqual(t.looksLikePdf(Buffer.from(await t.protectPdf(a, 'secret'))), true);
});

// how many dark points a picture has
async function ink(picture) {
  const { loadImage, createCanvas } = require('canvas');
  const img = await loadImage(picture);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, img.width, img.height);
  let n = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] < 128 && data[i + 3] > 0) n += 1;
  return n;
}

test('a page that is drawn keeps its text, also when the font is only named in the PDF', async () => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  for (const name of ['Helvetica', 'HelveticaBold', 'TimesRoman', 'Courier']) {
    const doc = await PDFDocument.create();
    doc.addPage([420, 100]).drawText('Invoice 2026 total', { x: 20, y: 40, size: 28, font: await doc.embedFont(StandardFonts[name]) });
    const pdf = Buffer.from(await doc.save());
    const [page] = await t.renderPages(Buffer.from(pdf), { scale: 1 });
    assert.ok(await ink(Buffer.from(page.buffer || page)) > 500, `${name}: the text is missing in the picture`);
    const [small] = await t.renderPages(Buffer.from(await t.compressPdf(Buffer.from(pdf))), { scale: 1 });
    assert.ok(await ink(Buffer.from(small.buffer || small)) > 300, `${name}: the text is missing after compressing`);
  }
});
