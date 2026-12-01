import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream, rgb } from './vendor/pdf-lib.js';
import { formFields } from './form-fields.js';
import { makePdf } from './integrations.js';

const originalHash = '67ea81156eb895b8ffb828e2942550af1879369505e788ac8aef80c0a04a643c';
const originalStreamLength = 45975;
// The two text objects belonging to the original's preprinted employee and cost carrier.
const fixedTextRanges = [[45074, 45296], [45741, 45974]];
const color = rgb(.231, .168, .411);
const centeredFields = /^(Art der Ausgabe|Ausgaben|ERKreditk|FahrtTyp|Name(?:[1-3])?$|Mitfahrer|GefahreneKM|StartKM|EndKM|Satz|Ansatz|Kilometergeld|TagRow|Mittagessen bezahlt durchRow|Abendessen bezahlt durchRow)/;
const amounts = /^(Ausgaben|ERKreditk|Ansatz|Kilometergeld)/;
const integer = /^(StartKM|EndKM|GefahreneKM)/;
const decimals = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const thousands = new Intl.NumberFormat('de-DE', { useGrouping: 'always' });
export const maxTemplateSize = 3_000_000;

export async function prepareTravelTemplate(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== originalHash) {
    throw new Error('Verwende die Originaldatei „0_VORLAGE REISERECHNUNG.pdf“. Diese Datei hat einen anderen Stand.');
  }

  const original = await PDFDocument.load(bytes);
  const page = original.getPage(0);
  const contents = PDFName.of('Contents');
  const raw = page.node.lookup(contents);
  if (!(raw instanceof PDFRawStream)) throw new Error('Die Formularstruktur ist unerwartet.');
  const content = decodePDFRawStream(raw).decode().slice();
  if (content.length !== originalStreamLength) throw new Error('Die Formularstruktur ist unerwartet.');
  for (const [start, end] of fixedTextRanges) content.fill(0x20, start, end);
  page.node.set(contents, original.context.register(original.context.flateStream(content)));
  page.node.delete(PDFName.of('Annots'));

  // Copy only the page background into a new document. Form actions and source
  // document metadata stay out of both the local blank and the exported PDF.
  const blank = await PDFDocument.create();
  const background = await blank.embedPage(page);
  blank.addPage([page.getWidth(), page.getHeight()]).drawPage(background);
  return blank.save();
}

function normalizedValue(name, raw) {
  if (!raw) return '';
  if (amounts.test(name)) return decimals.format(Number(raw.replace(',', '.')));
  if (integer.test(name)) return thousands.format(Number(raw));
  return raw.replace(/\s+/gu, ' ').trim().normalize('NFC');
}

function textMetrics(text, font) {
  try {
    return { width: font.widthOfTextAtSize(text, 1) };
  } catch {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.font = '100px Arial, sans-serif';
    return { width: context.measureText(text).width / 100, canvas };
  }
}

function fitLines(text, font, maxSize, width, height, wrap) {
  const single = textMetrics(text, font);
  if (single.width * maxSize <= width) return { size: maxSize, lines: [{ text, ...single }] };
  if (wrap) {
    const words = text.split(' ');
    let best;
    for (let cut = 1; cut < words.length; cut += 1) {
      const first = words.slice(0, cut).join(' ');
      const second = words.slice(cut).join(' ');
      const a = textMetrics(first, font);
      const b = textMetrics(second, font);
      const size = Math.min(maxSize, height / 1.65, width / Math.max(a.width, b.width));
      if (!best || size > best.size) best = { size, lines: [{ text: first, ...a }, { text: second, ...b }] };
    }
    if (best && best.size > Math.min(maxSize, width / single.width)) return best;
  }
  return { size: Math.min(maxSize, width / single.width), lines: [{ text, ...single }] };
}

async function drawField(pdf, page, font, name, rect, maximumSize, value) {
  const [left, top, right, bottom] = rect;
  const width = right - left - 4;
  const height = bottom - top;
  const wrap = /^(Von bisRow|Name(?:[1-3])?$|Grund der Reise|wohin|Art der Ausgabe|Name Dienstnehmer)/.test(name);
  const { size, lines } = fitLines(value, font, maximumSize, width, height, wrap);
  if (size < 4.5) throw new Error('Der Eintrag für „' + name + '“ ist zu lang für das PDF-Formular.');

  for (const [i, info] of lines.entries()) {
    const center = centeredFields.test(name);
    const x = center ? (left + right - info.width * size) / 2 : left + 2;
    const y = page.getHeight() - (top + bottom) / 2 - size * .32 +
      ((lines.length - 1) / 2 - i) * size * .89;
    if (!info.canvas) {
      page.drawText(info.text, { x, y, size, font, color });
      continue;
    }
    const scale = 4;
    const canvas = info.canvas;
    canvas.width = Math.ceil((info.width * size + 2) * scale);
    canvas.height = Math.ceil(size * 1.5 * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.font = size + 'px Arial, sans-serif';
    ctx.fillStyle = '#3b2b69';
    ctx.fillText(info.text, 0, size);
    const image = await pdf.embedPng(canvas.toDataURL('image/png'));
    page.drawImage(image, { x, y: y + size - canvas.height / scale, width: canvas.width / scale, height: canvas.height / scale });
  }
}

export function travelPdfFilename(trip) {
  return 'Reiseabrechnung-' + trip.startDate + '.pdf';
}

export function createTravelPdf(trip, template) {
  return makePdf(trip, async ({ fields, costCarrier }) => {
    const pdf = await PDFDocument.load(template);
    pdf.setTitle('Reiseabrechnung');
    pdf.setCreator('Dienstreise');
    const page = pdf.getPage(0);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    fields.Kostenträger = costCarrier;
    fields.Satz = '0,5';
    for (const [name, rect, size] of formFields) {
      const value = normalizedValue(name, fields[name]);
      if (value) await drawField(pdf, page, font, name, rect, size, value);
    }
    return pdf.save();
  });
}
