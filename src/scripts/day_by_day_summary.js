const fs = require('fs');
const path = require('path');
const { getItemInfo } = require('../config/tornItemsCatalog');

const report = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'logs', 'comprehensive_analysis_report.json'), 'utf8'));
const flightLogs = report.flightLogs;

// Destinations map in Torn
const AREA_NAMES = {
  1: 'Torn City',
  2: 'Mexico',
  3: 'Cayman Islands', // Note: Cayman is 3 or 12? Let's check
  4: 'Canada',
  5: 'Hawaii',
  6: 'United Kingdom', // Let's check
  7: 'Argentina',
  8: 'Switzerland',
  9: 'Japan or Canada?',
  10: 'United Kingdom',
  11: 'South Africa',
  12: 'United Arab Emirates or Cayman Islands?'
};

// Let's inspect flight logs and travel fees
let totalTravelFees = 0;
const flightsByDestination = {};

for (const f of flightLogs) {
  if (f.title.toLowerCase().includes('travel fee')) {
    totalTravelFees += f.data.cost || 0;
  }
  if (f.title.toLowerCase().includes('travel depart') && f.data.destination !== 1) {
    const dest = f.data.destination;
    flightsByDestination[dest] = (flightsByDestination[dest] || 0) + 1;
  }
}

console.log('Total Travel Fees Paid:', totalTravelFees);
console.log('Departures by Destination Area ID:', flightsByDestination);

// Also let's inspect day-by-day flight count
const days = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'];
const dayStats = {};

for (const d of days) {
  dayStats[d] = {
    flights: 0,
    itemsBought: 0,
    buyCost: 0,
    itemsSold: 0,
    revenue: 0,
    fees: 0
  };
}

for (const f of flightLogs) {
  const d = f.date.substring(0, 10);
  if (dayStats[d] && f.title.toLowerCase().includes('travel depart') && f.data.destination !== 1) {
    dayStats[d].flights++;
  }
}

for (const p of report.itemPurchases) {
  const d = p.date.substring(0, 10);
  if (dayStats[d]) {
    dayStats[d].itemsBought += p.qty;
    dayStats[d].buyCost += p.costTotal;
  }
}

for (const s of report.itemSales) {
  const d = s.date.substring(0, 10);
  if (dayStats[d]) {
    dayStats[d].itemsSold += s.qty;
    dayStats[d].revenue += s.costTotal;
    dayStats[d].fees += s.fee;
  }
}

console.log('\nDay-by-Day Financial and Travel Metrics:');
console.table(dayStats);

process.exit(0);
