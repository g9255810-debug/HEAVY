// ===== FEE RATES (change these numbers to match your college's real rates) =====
// All rates are per month, in rupees.
const ROOM_RATES = { 'Single': 5000, 'Double': 4000, 'Triple': 3000, 'Four-sharing': 2500 };
const FACILITY_RATES = { 'Wi-Fi': 300, 'Laundry': 400, 'Mess': 3000, 'Gym': 500, 'Hot water': 200 };

function monthsBetween(joining, leaving) {
  if (!leaving) return 1; // no leaving date yet: bill one month
  const a = new Date(joining), b = new Date(leaving);
  if (isNaN(a) || isNaN(b)) return 1;
  // whole calendar months, and any extra days count as one more month
  let m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  if (b.getDate() > a.getDate()) m += 1;
  return Math.max(1, m);
}

function calcFee({ room_type, facilities = [], joining_date, leaving_date }) {
  const months = monthsBetween(joining_date, leaving_date);
  const lines = [];
  if (ROOM_RATES[room_type] !== undefined)
    lines.push({ label: room_type + ' room', rate: ROOM_RATES[room_type], amount: ROOM_RATES[room_type] * months });
  for (const f of facilities)
    if (FACILITY_RATES[f] !== undefined)
      lines.push({ label: f, rate: FACILITY_RATES[f], amount: FACILITY_RATES[f] * months });
  return { months, open: !leaving_date, lines, total: lines.reduce((a, l) => a + l.amount, 0) };
}

module.exports = { calcFee, ROOM_RATES, FACILITY_RATES };