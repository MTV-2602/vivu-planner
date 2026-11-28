import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ItineraryItem } from '../../ai/gemini.service';
import { scheduleSelectedPlaces, type CartCandidate } from '../selectedCartSchedule';

it('schedules only selected places, once each, and retains their data', () => {
  const cart: CartCandidate[] = [
    { google_place_id: 'a', name: 'Bảo tàng', address: 'Hà Nội', category: 'attraction',
      lat: 21, lng: 105, rating: 4, price_level: 1, estimatedCost: 75_000 },
    { google_place_id: 'b', name: 'Cà phê', address: 'Hà Nội', category: 'dining',
      lat: 21, lng: 105, rating: 4, price_level: 1, duration: 22 },
  ];
  const modelItem: ItineraryItem = {
    google_place_id: 'a', title: 'Tên do AI đổi', item_type: 'experience', description: '',
    start_time: '09:17', end_time: '09:38', order_index: 0,
  };
  const days = scheduleSelectedPlaces({ budget_summary: { estimated_total: 0, remaining: 0 }, days: [
    { day_number: 1, date: '', weather_note: 'Nắng', items: [modelItem, modelItem,
      { ...modelItem, google_place_id: 'unselected', title: 'Địa điểm ngoài giỏ' }] },
  ] }, cart, '2027-01-15', 2);

  assert.deepEqual(days.map((day) => day.items.map((item) => item.google_place_id)), [['a'], ['b']]);
  assert.equal(days[0].date, '2027-01-15');
  assert.equal(days[0].items[0].title, 'Bảo tàng');
  assert.equal(days[0].items[0].item_type, 'attraction');
  assert.equal(days[0].items[0].estimated_cost, 75_000);
  assert.equal(days[0].items[0].start_time, '09:17');
  assert.equal(days[0].items[0].end_time, '09:38');
  assert.equal(days[1].items[0].end_time, '08:22');
});
