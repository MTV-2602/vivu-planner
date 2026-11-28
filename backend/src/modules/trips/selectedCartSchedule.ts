import type { GeneratedItinerary, ItineraryDay, ItineraryItem } from '../ai/gemini.service';
import type { PlaceCandidate } from '../places/places.service';

export type CartCandidate = PlaceCandidate & { estimatedCost?: number | null; duration?: number };

const nameKey = (value: string) => value.normalize('NFC').trim().toLocaleLowerCase('vi-VN');
const toClock = (minutes: number) => [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':');
const toMinutes = (value?: string) => {
  const match = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/.exec(value || '');
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes <= 1440 ? minutes : null;
};

export function scheduleSelectedPlaces(generated: GeneratedItinerary, cart: CartCandidate[], startDate: string, daysCount: number): ItineraryDay[] {
  const byId = new Map(cart.map((place) => [place.google_place_id, place]));
  const byName = new Map(cart.map((place) => [nameKey(place.name), place]));
  const days: ItineraryDay[] = Array.from({ length: daysCount }, (_, index) => ({
    day_number: index + 1,
    date: new Date(Date.parse(startDate.slice(0, 10) + 'T00:00:00Z') + index * 86_400_000).toISOString().slice(0, 10),
    weather_note: '',
    items: [],
  }));
  const remaining = new Set(byId.keys());

  const add = (day: ItineraryDay, place: CartCandidate, begin: number, end: number, description?: string) => {
    day.items.push({
      item_type: place.category, title: place.name, description: description || place.address,
      google_place_id: place.google_place_id, estimated_cost: place.estimatedCost,
      lat: place.lat, lng: place.lng, address: place.address,
      start_time: toClock(begin), end_time: toClock(end), order_index: 0,
    });
    remaining.delete(place.google_place_id);
  };

  for (const suggestion of generated.days || []) {
    const day = days[Number(suggestion.day_number) - 1];
    if (!day) continue;
    day.weather_note = suggestion.weather_note || day.weather_note;
    for (const item of suggestion.items || []) {
      const place = byId.get(item.google_place_id || '') || byName.get(nameKey(item.title || ''));
      const begin = toMinutes(item.start_time);
      const end = toMinutes(item.end_time);
      if (place && remaining.has(place.google_place_id) && begin !== null && end !== null && end > begin) {
        add(day, place, begin, end, item.description);
      }
    }
  }

  const findGap = (day: ItineraryDay, duration: number, initialMinute = 8 * 60) => {
    let start = initialMinute;
    const intervals = day.items.map((item) => ({
      start: toMinutes(item.start_time)!, end: toMinutes(item.end_time)!,
    })).sort((a, b) => a.start - b.start);
    for (const interval of intervals) {
      if (start + duration <= interval.start) return start;
      start = Math.max(start, interval.end);
    }
    return start + duration <= 1440 ? start : null;
  };

  for (const id of remaining) {
    const place = byId.get(id)!;
    const duration = place.duration || 60;
    const orderedDays = [...days].sort((a, b) => a.items.length - b.items.length);
    const day = orderedDays.find((option) => findGap(option, duration) !== null) || orderedDays[0];
    const begin = findGap(day, duration) ?? findGap(day, duration, 0) ?? 8 * 60;
    add(day, place, begin, Math.min(begin + duration, 1440));
  }

  const byTime = (a: ItineraryItem, b: ItineraryItem) => a.start_time!.localeCompare(b.start_time!);
  for (const day of days) {
    day.items.sort(byTime).forEach((item, index) => { item.order_index = index + 1; });
  }
  return days;
}
