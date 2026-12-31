/**
 * lib/stations.js
 *
 * Which warehouse station prints + pulls each ShipStation store's orders.
 * Store names are exactly as they appear in ShipStation (active stores, pulled Dec 31 2026).
 * `confirm: true` = Jaclyn's working assumption, still to confirm with Ashley (see ASHLEY_QUESTIONS).
 *
 * Label timing rule (all stations): orders in before 1 PM ET ship today. The last label print after
 * 1 PM includes every order up to the moment of printing (a 1:15 print takes 1:01–1:15 orders too);
 * orders after that print count toward tomorrow's tally.
 */
const STATIONS = {
  1: { name: 'Station 1', what: 'Amazon / Walmart seller-fulfilled + Luccini (also where FBA unit labels print)' },
  2: { name: 'Station 2', what: '3PL brand stores' },
  3: { name: 'Station 3', what: 'Skinuva + Amazon returns (Del; FBA box labels)' },
  4: { name: 'Station 4', what: 'Dazzle Dry stores' },
};

const STORE_STATION = [
  // Station 1
  { store: 'newderm @ amazon.COM', station: 1 },
  { store: 'newderm @ amazon.MX', station: 1 },
  { store: 'newderm @ Walmart', station: 1 },
  { store: 'Dazzle Dry @ Amazon.com', station: 1 },
  { store: 'HIGHONLOVE @ Amazon.com', station: 1 },
  { store: 'newderm @ amazon.CA', station: 1, confirm: true },
  { store: 'newderm @ amazon.com.au', station: 1, confirm: true },
  { store: 'Dazzle Dry @ Amazon.ca', station: 1, confirm: true },
  { store: 'HIGHONLOVE @ Amazon.CA', station: 1, confirm: true },
  { store: 'Luccini', station: 1 },
  { store: 'Luccini - Team Store', station: 1 },
  { store: 'Luccini - OMG Team Stores', station: 1 },
  { store: 'Luccini - Manual Ships', station: 1 },
  { store: 'Manual Orders', station: 1, confirm: true },
  // Station 2
  { store: 'just björn', station: 2 },
  { store: 'HighonLove Website', station: 2 },
  { store: 'High on Love', station: 2 }, // Shopify store with no orders yet — kept here so nothing is missed
  { store: 'Evólis Professional USA', station: 2 },
  { store: 'MiGuard', station: 2 },
  { store: 'Anicura', station: 2 },
  { store: 'Salcura', station: 2 },
  { store: 'Hillside Candle', station: 2 },
  { store: 'Rosalique', station: 2 },
  { store: 'eraclea Skincare', station: 2 },
  { store: 'eraclea Wholesale', station: 2, confirm: true },
  { store: 'Prohibition Wellness', station: 2 },
  // Station 3
  { store: 'Skinuva - Web', station: 3 },
  { store: 'Skinuva - Professional', station: 3 },
  // Station 4
  { store: 'VBC - DTC', station: 4 },
  { store: 'VBC - PRO', station: 4 },
  { store: 'VBC - Employee', station: 4 },
  { store: 'VBC - Manual Orders', station: 4 },
  { store: 'VBC - VVSC', station: 4 },
  // never shown
  { store: 'VBC - DEV - DO NOT SHIP', station: null },
];

const ASHLEY_QUESTIONS = [
  '"Manual Orders" (not the VBC one) — is Station 1 right?',
  'eraclea Wholesale — Station 2 like the other eraclea orders, or handled differently?',
  'International Amazon stores (newderm amazon.CA / amazon.com.au, Dazzle Dry Amazon.ca, HIGHONLOVE Amazon.CA) — Station 1 with the other Amazon seller-fulfilled orders, or Station 3?',
];

// Any active store not in the list goes to Ashley's page as "unassigned" so nothing is missed.
const norm = s => String(s || '').trim().toLowerCase();
const stationFor = storeName => { const m = STORE_STATION.find(x => norm(x.store) === norm(storeName)); return m ? m.station : undefined; };

module.exports = { STATIONS, STORE_STATION, ASHLEY_QUESTIONS, stationFor };
