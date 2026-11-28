const PHAN_THIET = { lat: 10.9288, lng: 108.1021, radiusKm: 45 };
const PHU_QUY = { lat: 10.523, lng: 108.953, radiusKm: 12 };

const normalize = (text: string) => text.toLowerCase().replace(/đ/g, 'd').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function getPhanThietPoolScope(destination: string) {
  const name = normalize(destination);
  const mainland = /\b(phan thiet|mui ne)\b/.test(name) || name === 'binh thuan' || name === 'binh thuan cu';
  const island = /\bphu quy\b/.test(name);
  if (!mainland && !island) return null;

  const zones = [...(mainland ? [PHAN_THIET] : []), ...(island ? [PHU_QUY] : [])];
  return {
    center: { lat: zones[0].lat, lng: zones[0].lng },
    contains(place: { lat?: unknown; lng?: unknown; address?: unknown }) {
      const lat = Number(place?.lat), lng = Number(place?.lng);
      const address = normalize(String(place?.address ?? ''));
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || /\b(ho chi minh|tp hcm|tphcm|sai gon)\b/.test(address)) return false;
      return zones.some(zone => Math.hypot((lat - zone.lat) * 111, (lng - zone.lng) * 109) <= zone.radiusKm);
    },
  };
}

export function filterSavedPlaceSuggestions(destination: string, suggestions: unknown): any[] {
  const places = Array.isArray(suggestions) ? suggestions : [];
  const scope = getPhanThietPoolScope(destination);
  return scope ? places.filter(scope.contains) : places;
}

// Tọa độ và mã đối tượng từ OpenStreetMap.
export const PHAN_THIET_LANDMARKS = [
  { name: 'Dinh Vạn Thủy Tú', category: 'attraction', address: 'Vạn Thủy Tú, Phan Thiết', lat: 10.9231943, lng: 108.1000501, osm: 'way/541543831' },
  { name: 'Tháp Po Sah Inư', category: 'attraction', address: 'Phú Hài, Phan Thiết', lat: 10.9360535, lng: 108.1461223, osm: 'node/491586802' },
  { name: 'Đồi cát bay Mũi Né', category: 'attraction', address: 'Mũi Né, Phan Thiết', lat: 10.949071, lng: 108.2953639, osm: 'way/1453744510' },
  { name: 'Suối Tiên Mũi Né', category: 'attraction', address: 'Hàm Tiến, Phan Thiết', lat: 10.94941, lng: 108.2062385, osm: 'node/5087674521' },
  { name: 'Hải đăng Kê Gà', category: 'attraction', address: 'Mũi Kê Gà, Hàm Thuận Nam', lat: 10.6952853, lng: 107.9915815, osm: 'way/1272874768' },
  { name: 'Chợ Lớn Phan Thiết', category: 'attraction', address: 'Phan Thiết', lat: 10.9260205, lng: 108.0968427, osm: 'way/541543889' },
  { name: 'Chợ Hàm Tiến', category: 'attraction', address: 'Hàm Tiến, Phan Thiết', lat: 10.954117, lng: 108.2451404, osm: 'node/2287646994' },
  { name: 'Bánh Căn Tắm (chi nhánh 2)', category: 'dining', address: 'Hàm Tiến, Phan Thiết', lat: 10.9551806, lng: 108.2344694, osm: 'node/12769685301' },
  { name: 'Mường Thanh Holiday Mũi Né', category: 'hotel', address: 'Hàm Tiến, Phan Thiết', lat: 10.94964, lng: 108.257925, osm: 'node/4787719854' },
  { name: 'Mia Resort Mũi Né', category: 'hotel', address: 'Hàm Tiến, Phan Thiết', lat: 10.9443937, lng: 108.1958566, osm: 'node/2057002665' },
] as const;
