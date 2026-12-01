export const LIMITS = Object.freeze({ rides: 4, expenses: 7, meals: 5 });
export const emptyProfile = () => ({ firstName: '', lastName: '', email: '', costCarrier: '' });
export function profileForTrip(profile) {
  return Object.fromEntries(Object.keys(emptyProfile()).map(key => [key, profile?.[key] ?? '']));
}

export const emptyRide = () => ({ route: '', vehicle: '', startKm: '', endKm: '', passengers: '', names: '' });
export const emptyExpense = () => ({ description: '', outOfPocket: '', companyPaid: '' });
export const emptyMeal = () => ({ day: '', lunch: '', dinner: '' });
const dateTimeFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function viennaNow(date = new Date()) {
  const values = Object.fromEntries(dateTimeFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return { date: values.year + '-' + values.month + '-' + values.day, time: values.hour + ':' + values.minute };
}

export function newTrip(profile, now = new Date()) {
  const local = viennaNow(now);
  return {
    id: crypto.randomUUID(), createdAt: now.toISOString(), updatedAt: now.toISOString(), revision: 0,
    purpose: '', destination: '', startDate: local.date, startTime: local.time, endDate: '', endTime: '',
    signDate: '', profile: profileForTrip(profile), rides: [emptyRide()], expenses: [], meals: []
  };
}

export function wholeNumber(value) {
  const raw = String(value).trim();
  if (!/^\d+$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) ? number : null;
}

export function readCents(value) {
  const raw = String(value).trim();
  if (!/^\d{1,8}([,.]\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split(/[,.]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

// Original Android/PDF logic. Calculate with integer cents.
export function calculateRide(ride) {
  const start = wholeNumber(ride.startKm);
  const end = wholeNumber(ride.endKm);
  const passengers = ride.passengers.trim() ? wholeNumber(ride.passengers) : 0;
  if (start === null || end === null || end <= start || passengers === null ||
      !['Privat', 'Firma'].includes(ride.vehicle)) return null;
  const km = end - start;
  const referenceCents = km * (50 + 15 * passengers);
  if (!Number.isSafeInteger(referenceCents)) return null;
  return { km, referenceCents, reimbursementCents: ride.vehicle === 'Firma' ? 0 : referenceCents };
}

export function totals(trip) {
  const validRides = trip.rides.map(calculateRide).filter(Boolean);
  return {
    km: validRides.reduce((sum, ride) => sum + ride.km, 0),
    mileage: validRides.reduce((sum, ride) => sum + ride.reimbursementCents, 0),
    expenses: trip.expenses.reduce((sum, row) => sum + (readCents(row.outOfPocket) ?? 0), 0)
  };
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function clock(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function tripStatus(trip) {
  if (trip.checkedAt) return 'Geprüft';
  return trip.endDate && trip.endTime ? 'In Bearbeitung' : 'Offen';
}

export function validateTrip(trip) {
  const issues = [];
  const add = (field, message) => issues.push({ field, message });
  for (const [field, label] of Object.entries({
    purpose: 'Reisegrund', destination: 'Reiseziel',
    'profile.firstName': 'Vorname', 'profile.lastName': 'Nachname',
    'profile.costCarrier': 'Kostenträger'
  })) {
    const value = field.startsWith('profile.') ? trip.profile[field.slice(8)] : trip[field];
    if (!value.trim()) add(field, label + ' fehlt.');
  }
  if (trip.profile.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trip.profile.email.trim())) {
    add('profile.email', 'E-Mail-Adresse ist ungültig.');
  }
  for (const [field, label] of Object.entries({ start: 'Reisebeginn', end: 'Reiseende' })) {
    if (!validDate(trip[field + 'Date'])) add(field + 'Date', label + ' braucht ein gültiges Datum.');
    if (!clock(trip[field + 'Time'])) add(field + 'Time', label + ' braucht eine gültige Uhrzeit.');
  }
  if (!issues.some(issue => /^(start|end)/.test(issue.field)) &&
      trip.endDate + trip.endTime <= trip.startDate + trip.startTime) {
    add('endTime', 'Das Reiseende muss nach dem Reisebeginn liegen.');
  }
  if (!validDate(trip.signDate)) {
    add('signDate', trip.signDate ? 'Datum der Einreichung ist ungültig.' : 'Datum der Einreichung fehlt.');
  }

  trip.rides.forEach((ride, index) => {
    const field = 'rides.' + index + '.';
    const name = 'Fahrt ' + (index + 1) + ': ';
    if (!ride.route.trim()) add(field + 'route', name + 'Strecke fehlt.');
    if (!['Privat', 'Firma'].includes(ride.vehicle)) add(field + 'vehicle', name + 'Fahrzeug fehlt.');
    const start = wholeNumber(ride.startKm);
    const end = wholeNumber(ride.endKm);
    if (start === null || start > 99999999) add(field + 'startKm', name + 'Startkilometerstand ist ungültig.');
    if (end === null || end > 99999999) add(field + 'endKm', name + 'Endkilometerstand ist ungültig.');
    else if (start !== null && end <= start) add(field + 'endKm', name + 'Endkilometerstand muss größer sein.');
    const passengers = wholeNumber(ride.passengers);
    if (ride.passengers.trim() && (passengers === null || passengers > 99)) {
      add(field + 'passengers', name + 'Anzahl der Mitfahrer muss zwischen 0 und 99 liegen.');
    }
  });

  trip.expenses.forEach((row, index) => {
    if (!Object.values(row).some(value => value.trim())) return;
    const field = 'expenses.' + index + '.';
    const name = 'Ausgabe ' + (index + 1) + ': ';
    if (!row.description.trim()) add(field + 'description', name + 'Bezeichnung fehlt.');
    for (const key of ['outOfPocket', 'companyPaid']) {
      if (row[key].trim() && readCents(row[key]) === null) add(field + key, name + 'Betrag ist ungültig.');
    }
    if (!row.outOfPocket.trim() && !row.companyPaid.trim()) add(field + 'outOfPocket', name + 'Betrag fehlt.');
  });
  trip.meals.forEach((row, index) => {
    if (!Object.values(row).some(value => value.trim())) return;
    if (!validDate(row.day) || row.day < trip.startDate || row.day > trip.endDate) {
      add('meals.' + index + '.day', 'Tagesgeld ' + (index + 1) + ': Datum muss innerhalb der Reise liegen.');
    }
  });
  return issues;
}
