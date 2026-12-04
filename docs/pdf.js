import { PDFDocument, StandardFonts, rgb } from './vendor/pdf-lib.js';
import { formFields } from './form-fields.js';
import { makePdf } from './integrations.js';

const color = rgb(.231, .168, .411);
const centeredFields = /^(Art der Ausgabe|Ausgaben|ERKreditk|FahrtTyp|Name(?:[1-3])?$|Mitfahrer|GefahreneKM|StartKM|EndKM|Satz|Ansatz|Kilometergeld|TagRow|Mittagessen bezahlt durchRow|Abendessen bezahlt durchRow)/;
const passengerField = /^Name([1-3])?$/;
const minimumSize = 4.5;
const amounts = /^(Ansatz|Kilometergeld)/;
const integer = /^(StartKM|EndKM)/;
const decimals = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const thousands = new Intl.NumberFormat('de-DE', { useGrouping: 'always' });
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

function fitLines(text, font, maxSize, width, height, wrap, splitAtComma) {
  const single = textMetrics(text, font);
  if (single.width * maxSize <= width) return { size: maxSize, lines: [{ text, ...single }] };
  if (wrap) {
    let best;
    const separators = splitAtComma ? / +|,(?=\S)/gu : / +/gu;
    for (const match of text.matchAll(separators)) {
      const cut = match.index + match[0].length;
      const first = text.slice(0, cut).trimEnd();
      const second = text.slice(cut);
      if (!second) continue;
      const a = textMetrics(first, font);
      const b = textMetrics(second, font);
      const size = Math.min(maxSize, height / 1.65, width / Math.max(a.width, b.width));
      if (!best || size > best.size) best = { size, lines: [{ text: first, ...a }, { text: second, ...b }] };
    }
    if (best && best.size > Math.min(maxSize, width / single.width)) return best;
  }
  return { size: Math.min(maxSize, width / single.width), lines: [{ text, ...single }] };
}

async function drawField(pdf, page, font, name, rect, maximumSize, value, appendix) {
  const [left, top, right, bottom] = rect;
  const width = right - left - 4;
  const height = bottom - top;
  const wrap = /^(Von bisRow|Name(?:[1-3])?$|Grund der Reise|wohin|Art der Ausgabe|Name Dienstnehmer)/.test(name);
  const passenger = passengerField.exec(name);
  let { size, lines } = fitLines(value, font, maximumSize, width, height, wrap, Boolean(passenger));
  if (size < minimumSize) {
    if (!appendix || (!passenger && name !== 'Name Dienstnehmer')) {
      throw new Error('Der Eintrag für „' + name + '“ ist zu lang für das PDF-Formular.');
    }

    const label = passenger ? 'Fahrt ' + (Number(passenger[1] || 0) + 1) + ' – Mitfahrer' : 'Name';
    appendix.push({ label, value });
    const text = 'siehe S. ' + (pdf.getPageCount() + 1);
    ({ size, lines } = fitLines(text, font, maximumSize, width, height, false));
  }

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

function splitAppendixLines(text, font, size, width) {
  const lines = [];
  let rest = text;
  while (rest) {
    let length = 0;
    let separator = 0;
    for (const char of rest) {
      const next = length + char.length;
      if (textMetrics(rest.slice(0, next), font).width * size > width) break;
      length = next;
      if (char === ' ' || char === ',') separator = length;
    }
    const cut = length === rest.length ? length : separator || length || Array.from(rest)[0].length;
    lines.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return lines;
}

async function drawAppendix(pdf, page, font, appendix) {
  const { width, height } = page.getSize();
  const extra = pdf.addPage([width, height]);
  const margin = 44;
  extra.drawText('Reiseabrechnung – Beiblatt', { x: margin, y: height - 60, size: 16, font, color });
  let top = 84;
  for (const { label, value } of appendix) {
    extra.drawText(label, { x: margin, y: height - top - 12, size: 12, font, color });
    top += 20;
    for (const line of splitAppendixLines(value, font, 11, width - 2 * margin - 4)) {
      await drawField(pdf, extra, font, '', [margin - 2, top, width - margin - 2, top + 16], 11, line);
      top += 16;
    }
    top += 14;
  }
}

export function travelPdfFilename(trip, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('de-AT', {
    timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', year: '2-digit'
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  const purpose = String(trip.purpose || '').normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().replace(/[. ]+$/, '')
    .slice(0, 100) || 'Dienstreise';
  return 'Reiserechnung_' + purpose + '_' + parts.day + parts.month + parts.year + '.pdf';
}

export function createTravelPdf(trip) {
  return makePdf(trip, async ({ fields, costCarrier }) => {
    const response = await fetch(new URL('./forms/reiseabrechnung.pdf', import.meta.url));
    if (!response.ok) throw new Error('Das Originalformular konnte nicht geladen werden.');
    const pdf = await PDFDocument.load(await response.arrayBuffer());
    pdf.setTitle('Reiseabrechnung');
    pdf.setCreator('Dienstreise');
    const page = pdf.getPage(0);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    fields.Kostenträger = costCarrier;
    fields.Satz = '0,5';
    const appendix = [];
    for (const [name, rect, size] of formFields) {
      const value = normalizedValue(name, fields[name]);
      if (value) await drawField(pdf, page, font, name, rect, size, value, appendix);
    }
    if (appendix.length) await drawAppendix(pdf, page, font, appendix);
    return pdf.save();
  });
}
