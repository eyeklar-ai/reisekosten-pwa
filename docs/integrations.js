import { calculateRide, readCents, validateTrip, viennaNow } from './model.js';

const dateAT = value => value ? value.split('-').reverse().join('.') : '';
const euros = cents => cents == null ? '' : (cents / 100).toFixed(2).replace('.', ',');

export function pdfPayload(trip) {
  const issues = validateTrip(trip);
  if (issues.length) throw new Error(issues[0].message);
  const fields = {
    'Name Dienstnehmer': [trip.profile.firstName.trim(), trip.profile.lastName.trim()].join(' '),
    'Kostenstelle': trip.profile.costCenter.trim(),
    'Grund der Reise': trip.purpose.trim(),
    'wohin': trip.destination.trim(),
    'Datum vom': dateAT(trip.startDate),
    'Datum bis': dateAT(trip.endDate),
    'Datum Unterschrift': dateAT(trip.signDate || viennaNow().date),
    'Uhrzeit1': trip.startTime,
    'Uhrzeit2': trip.endTime
  };
  trip.rides.forEach((row, i) => {
    const suffix = i || '';
    const result = calculateRide(row);
    fields['Von bisRow' + (i + 1)] = row.route.trim();
    fields['FahrtTyp' + suffix] = row.vehicle;
    fields['Name' + suffix] = row.names.trim();
    fields['Mitfahrer' + suffix] = row.passengers.trim();
    fields['StartKM' + suffix] = row.startKm.trim();
    fields['EndKM' + suffix] = row.endKm.trim();
    fields['GefahreneKM' + suffix] = String(result.km);
    fields['Ansatz' + suffix] = euros(result.referenceCents);
    fields['Kilometergeld' + suffix] = euros(result.reimbursementCents);
  });
  trip.expenses.forEach((row, i) => {
    fields['Art der Ausgabe' + (i + 1)] = row.description.trim();
    fields['Ausgaben' + (i + 1)] = euros(readCents(row.outOfPocket));
    fields['ERKreditk' + (i + 1)] = euros(readCents(row.companyPaid));
  });
  trip.meals.forEach((row, i) => {
    fields['TagRow' + (i + 1)] = dateAT(row.day);
    fields['Mittagessen bezahlt durchRow' + (i + 1)] = row.lunch.trim();
    fields['Abendessen bezahlt durchRow' + (i + 1)] = row.dinner.trim();
  });
  return { fields, costCarrier: trip.profile.costCarrier.trim(), email: trip.profile.email.trim() };
}

// These adapters require an approved PDF template or a selected recognition provider.
export async function makePdf(trip, renderTemplate) {
  return renderTemplate(pdfPayload(trip));
}

export async function readOdometer(photo, recognize, { signal } = {}) {
  const result = await recognize(photo, { signal });
  if (!Number.isSafeInteger(result.km) || result.km < 0 || result.km > 99999999) {
    throw new Error('Kein gültiger Kilometerstand erkannt.');
  }
  return result.km;
}
