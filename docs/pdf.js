import { PDFDocument, StandardFonts, rgb } from './vendor/pdf-lib.js';
import { formFields } from './form-fields.js';
import { makePdf } from './integrations.js';

const color = rgb(.231, .168, .411);
const centeredFields = /^(Art der Ausgabe|Ausgaben|ERKreditk|FahrtTyp|Name(?:[1-3])?$|Mitfahrer|GefahreneKM|StartKM|EndKM|Satz|Ansatz|Kilometergeld|TagRow|Mittagessen bezahlt durchRow|Abendessen bezahlt durchRow)/;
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
    for (const [name, rect, size] of formFields) {
      const value = normalizedValue(name, fields[name]);
      if (value) await drawField(pdf, page, font, name, rect, size, value);
    }
    return pdf.save();
  });
}
