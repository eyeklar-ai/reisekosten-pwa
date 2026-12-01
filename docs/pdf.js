import { PDFDocument, StandardFonts, PageSizes, rgb } from './vendor/pdf-lib.js';
import { calculateRide, readCents, totals } from './model.js';
import { dateAT, makePdf } from './integrations.js';

const formatEuro = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
const formatNumber = new Intl.NumberFormat('de-AT');
const euro = cents => formatEuro.format(cents / 100).replace(/[\u00a0\u202f]/g, ' ');
const km = value => formatNumber.format(value) + ' km';
const ink = rgb(.095, .16, .135);
const green = rgb(.125, .345, .239);
const muted = rgb(.31, .39, .35);
const line = rgb(.82, .87, .84);
const margin = 44;

function normalize(text) {
  return String(text).replace(/\s+/gu, ' ').trim().normalize('NFC');
}

function measure(text, font, size) {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.font = size + 'px Arial, sans-serif';
    return context.measureText(text).width;
  }
}

function wrap(text, font, size, width) {
  const lines = [];
  let current = '';
  for (const word of normalize(text).split(' ')) {
    const next = current ? current + ' ' + word : word;
    if (measure(next, font, size) <= width) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = '';
    for (const char of word) {
      if (current && measure(current + char, font, size) > width) {
        lines.push(current);
        current = '';
      }
      current += char;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Keep Latin text selectable. For glyphs unavailable in the standard PDF fonts,
// draw the affected line with the browser's fonts without changing its spelling.
async function drawText(pdf, page, text, options) {
  try {
    options.font.encodeText(text);
  } catch {
    const { x, y, size, font, color } = options;
    const canvas = document.createElement('canvas');
    const scale = 3;
    const measured = measure(text, font, size);
    canvas.width = Math.ceil((measured + 4) * scale);
    canvas.height = Math.ceil(size * 1.65 * scale);
    const context = canvas.getContext('2d');
    context.scale(scale, scale);
    context.font = size + 'px Arial, sans-serif';
    context.direction = 'ltr';
    context.fillStyle = 'rgb(' + [color.red, color.green, color.blue].map(c => Math.round(c * 255)).join(',') + ')';
    context.fillText(text, 0, size);
    const image = await pdf.embedPng(canvas.toDataURL('image/png'));
    page.drawImage(image, { x, y: y + size - canvas.height / scale, width: canvas.width / scale, height: canvas.height / scale });
    return;
  }
  page.drawText(text, options);
}

export function travelPdfFilename(trip) {
  return 'Reiseabrechnung-' + trip.startDate + '.pdf';
}

export function createTravelPdf(trip) {
  return makePdf(trip, async ({ fields, costCarrier }) => {
    const pdf = await PDFDocument.create();
    pdf.setTitle('Reiseabrechnung');
    pdf.setCreator('Dienstreise');
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const [width, height] = PageSizes.A4;
    let page;
    let y;

    function newPage() {
      page = pdf.addPage(PageSizes.A4);
      y = height - margin;
      page.drawText('Reiseabrechnung', { x: margin, y: y - 23, size: 25, font: bold, color: green });
      page.drawText('Testexport der Reisekosten-App', { x: margin, y: y - 41, size: 10, font: regular, color: muted });
      y -= 63;
    }

    function reserve(points) {
      if (y - points < margin + 18) newPage();
    }

    function section(title) {
      reserve(60);
      y -= 11;
      page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, color: line, thickness: 1 });
      y -= 20;
      page.drawText(title, { x: margin, y, size: 13, font: bold, color: green });
      y -= 20;
    }

    async function row(label, value) {
      if (value === '') return;
      const labelWidth = 142;
      const lines = wrap(value, regular, 11, width - 2 * margin - labelWidth);
      reserve(Math.max(1, lines.length) * 15 + 5);
      page.drawText(label, { x: margin, y, size: 10, font: bold, color: muted });
      for (const text of lines) {
        await drawText(pdf, page, text, { x: margin + labelWidth, y, size: 11, font: regular, color: ink });
        y -= 15;
      }
      y -= 4;
    }

    newPage();
    section('Reise und Stammdaten');
    await row('Name', fields['Name Dienstnehmer']);
    await row('Kostenstelle', fields.Kostenstelle);
    await row('Kostenträger', costCarrier);
    await row('Reisegrund', fields['Grund der Reise']);
    await row('Reiseziel', fields.wohin);
    await row('Reisebeginn', fields['Datum vom'] + ' · ' + trip.startTime);
    await row('Reiseende', fields['Datum bis'] + ' · ' + trip.endTime);

    for (const [i, ride] of trip.rides.entries()) {
      const result = calculateRide(ride);
      section('Fahrt ' + (i + 1));
      await row('Strecke', ride.route);
      await row('Fahrzeug', ride.vehicle === 'Firma' ? 'Firmen-Kfz' : 'Privat-Kfz');
      await row('Kilometerstand', km(Number(ride.startKm)) + ' bis ' + km(Number(ride.endKm)));
      await row('Gefahrene Kilometer', km(result.km));
      await row('Mitfahrer', ride.names.trim()
        ? (ride.passengers.trim() || '0') + ' · ' + ride.names.trim() : (ride.passengers.trim() || '0'));
      await row('Ansatz / Kilometergeld', euro(result.referenceCents) + ' / ' + euro(result.reimbursementCents));
    }

    const expenses = trip.expenses.filter(row => row.description.trim());
    if (expenses.length) {
      section('Ausgaben');
      for (const expense of expenses) {
        await row('Ausgabe', expense.description);
        if (expense.outOfPocket.trim()) await row('Selbst bezahlt', euro(readCents(expense.outOfPocket)));
        if (expense.companyPaid.trim()) await row('Von der Firma bezahlt', euro(readCents(expense.companyPaid)));
      }
    }

    const meals = trip.meals.filter(row => row.day);
    if (meals.length) {
      section('Tagesgeld und bezahlte Essen');
      for (const meal of meals) {
        await row('Datum', dateAT(meal.day));
        if (meal.lunch.trim()) await row('Mittagessen bezahlt durch', meal.lunch);
        if (meal.dinner.trim()) await row('Abendessen bezahlt durch', meal.dinner);
      }
    }

    section('Summen');
    const result = totals(trip);
    await row('Strecke', km(result.km));
    await row('Kilometergeld', euro(result.mileage));
    await row('Selbst bezahlte Ausgaben', euro(result.expenses));
    await row('Unterschriftsdatum', trip.signDate ? dateAT(trip.signDate) : '');
    reserve(37);
    page.drawText('Unterschrift', { x: margin, y: y - 25, size: 10, font: bold, color: muted });
    page.drawLine({ start: { x: margin + 142, y: y - 25 }, end: { x: width - margin, y: y - 25 }, color: muted, thickness: .7 });

    const pages = pdf.getPages();
    for (const [i, sheet] of pages.entries()) {
      sheet.drawText('Seite ' + (i + 1) + ' / ' + pages.length, {
        x: margin, y: 26, size: 9, font: regular, color: muted
      });
    }
    return pdf.save();
  });
}
