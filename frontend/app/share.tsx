import { useEffect, useState } from 'react';
import { View, Text, ScrollView, Platform, Pressable, Linking } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { api } from '../lib/api';
import InteractiveMap, { MapItem } from '../components/InteractiveMap';
import GoogleMapsRoutePlanner from '../components/map/GoogleMapsRoutePlanner';
import { BRAND_COLORS, SITE_URL } from '../constants';
import PageSkeleton from '../components/loading/PageSkeleton';

interface ItineraryItem {
  id: string; item_type: string; title: string; description: string;
  start_time?: string; end_time?: string; estimated_cost?: number | null;
  location_lat?: number; location_lng?: number; google_place_id?: string;
}
interface ItineraryDay {
  id: string; day_number: number; date: string;
  weather_summary?: { note?: string }; items: ItineraryItem[];
}
interface TripData {
  id: string; title: string; destination_city: string;
  start_date: string; end_date: string; budget_total: number;
  traveler_count: number; status: string; days: ItineraryDay[];
}

const ITEM_TYPE_LABELS: Record<string, string> = {
  accommodation: '🏨 Lưu trú', dining: '🍽️ Ẩm thực', attraction: '🏔️ Tham quan',
  rental: '🛵 Thuê xe', experience: '✨ Trải nghiệm', transport: '🚌 Di chuyển',
};

function formatDate(s: string) {
  if (!s) return '';
  const p = s.split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : s;
}

function formatCost(c?: number | null) {
  if (c == null) return 'Liên hệ';
  if (c === 0) return 'Miễn phí';
  return `${Number(c).toLocaleString('vi-VN')}đ`;
}

export default function PublicShareTripPage() {
  const params = useLocalSearchParams<{ id: string }>();
  // Also parse from window.location.search if on web and params.id is missing
  const searchStr = Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.search ? window.location.search : '';
  const tripId = params.id || (searchStr ? new URLSearchParams(searchStr).get('id') : '') || '';

  const [trip, setTrip] = useState<TripData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [shareMapMode, setShareMapMode] = useState<'gmaps' | 'overview'>('gmaps');
  const [selectedShareDay, setSelectedShareDay] = useState<number>(1);

  useEffect(() => {
    if (!tripId) {
      // Không có ID → dừng loading và hiển thị lỗi thay vì spinner vô tận
      setLoading(false);
      setError('Link chia sẻ không hợp lệ');
      return;
    }
    api.get(`/trips/${tripId}/public`)
      .then(({ data }) => setTrip(data))
      .catch(() => setError('Không tìm thấy chuyến đi hoặc chuyến đi này không được chia sẻ công khai.'))
      .finally(() => setLoading(false));
  }, [tripId]);

  if (loading) {
    return <PageSkeleton rows={4} fullScreen label="Đang tải lịch trình" testID="skeleton-share" />;
  }

  if (error || !trip) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#FBF5EA', padding: 32, minHeight: 400 }}>
        <Text style={{ fontSize: 48, marginBottom: 16 }}>🗺️</Text>
        <Text style={{ fontSize: 18, fontWeight: '700', color: '#1B3A2D', marginBottom: 8 }}>Không tìm thấy</Text>
        <Text style={{ color: '#888', textAlign: 'center' }}>{error || 'Chuyến đi này không tồn tại.'}</Text>
      </View>
    );
  }

  const allMapItems: MapItem[] = trip.days.flatMap(day =>
    day.items.map(item => ({
      id: item.id,
      title: item.title,
      item_type: item.item_type,
      start_time: item.start_time,
      estimated_cost: item.estimated_cost,
      location_lat: item.location_lat,
      location_lng: item.location_lng,
      day_number: day.day_number,
      google_place_id: item.google_place_id,
    }))
  );

  const totalDays = trip.days.length;
  const numNights = Math.max(totalDays - 1, 0);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: '#FBF5EA' }}>
      {/* Hero Banner */}
      <View style={{ backgroundColor: BRAND_COLORS.primary, padding: 32, paddingTop: 48 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 12, fontWeight: '600', letterSpacing: 1.5 }}>✈️ CHIA SẺ TỪ VIVU PLANNER</Text>
        </View>
        <Text style={{ fontSize: 28, fontWeight: '800', color: '#fff', marginBottom: 8 }}>{trip.title}</Text>
        <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 15, marginBottom: 20 }}>📍 {trip.destination_city}</Text>

        {/* Quick Stats */}
        <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }}>
          {[
            { emoji: '📅', label: 'Khởi hành', value: formatDate(trip.start_date) },
            { emoji: '🌙', label: 'Thời gian', value: `${totalDays} ngày ${numNights} đêm` },
            { emoji: '👥', label: 'Số khách', value: `${trip.traveler_count} người` },
            { emoji: '💰', label: 'Ngân sách', value: `${Number(trip.budget_total).toLocaleString('vi-VN')}đ` },
          ].map(stat => (
            <View key={stat.label} style={{ flex: 1, minWidth: 120, backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 12, padding: 12, alignItems: 'center' }}>
              <Text style={{ fontSize: 18 }}>{stat.emoji}</Text>
              <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 10, marginTop: 4 }}>{stat.label}</Text>
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12, textAlign: 'center' }}>{stat.value}</Text>
            </View>
          ))}
        </View>
      </View>

      <View style={{ padding: 20, gap: 20 }}>
        {/* Interactive Map */}
        <View style={{ backgroundColor: '#fff', borderRadius: 20, padding: 20, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 10, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <Text style={{ fontSize: 17, fontWeight: '800', color: '#1B3A2D' }}>🗺️ Bản đồ & Lộ trình Google Maps</Text>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, maxWidth: '100%' }}>
              <Pressable
                onPress={() => setShareMapMode('gmaps')}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  minHeight: 44,
                  justifyContent: 'center',
                  borderRadius: 8,
                  backgroundColor: shareMapMode === 'gmaps' ? '#1A73E8' : '#F1F3F4',
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: shareMapMode === 'gmaps' ? '#FFF' : '#3C4043' }}>
                  🚗 Lộ trình Google Maps
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setShareMapMode('overview')}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  minHeight: 44,
                  justifyContent: 'center',
                  borderRadius: 8,
                  backgroundColor: shareMapMode === 'overview' ? '#09343f' : '#F1F3F4',
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: shareMapMode === 'overview' ? '#FFF' : '#3C4043' }}>
                  🌐 Toàn cảnh
                </Text>
              </Pressable>
            </View>
          </View>

          {shareMapMode === 'gmaps' ? (
            <View style={{ gap: 12 }}>
              {/* Day selection */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {trip.days.map(d => (
                  <Pressable
                    key={d.id}
                    onPress={() => setSelectedShareDay(d.day_number)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 8,
                      backgroundColor: selectedShareDay === d.day_number ? '#1A73E8' : '#F8F9FA',
                      borderWidth: 1,
                      borderColor: selectedShareDay === d.day_number ? '#1A73E8' : 'rgba(27,36,32,0.12)',
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '700', color: selectedShareDay === d.day_number ? '#FFF' : '#202124' }}>
                      Ngày {d.day_number}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {(() => {
                const currentDay = trip.days.find(d => d.day_number === selectedShareDay) || trip.days[0];
                const wps = (currentDay?.items || []).map(it => ({
                  id: it.id,
                  title: it.title,
                  address: it.description,
                  lat: it.location_lat,
                  lng: it.location_lng,
                  item_type: it.item_type,
                  start_time: it.start_time,
                  end_time: it.end_time,
                  estimated_cost: it.estimated_cost,
                  day_number: currentDay?.day_number,
                  google_place_id: it.google_place_id,
                }));

                return (
                  <GoogleMapsRoutePlanner
                    waypoints={wps}
                    cityName={trip.destination_city}
                    dayNumber={currentDay?.day_number}
                    dayTitle={`Lộ trình ngày ${currentDay?.day_number} tại ${trip.destination_city}`}
                    readOnly={true}
                    mapHeight={480}
                  />
                );
              })()}
            </View>
          ) : (
            <InteractiveMap
              items={allMapItems}
              cityName={trip.destination_city}
            />
          )}
        </View>

        {/* Itinerary Days */}
        {trip.days.map(day => (
          <View key={day.id} style={{ backgroundColor: '#fff', borderRadius: 20, padding: 20, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: BRAND_COLORS.primary, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: '#fff', fontWeight: '800', fontSize: 14 }}>{day.day_number}</Text>
              </View>
              <View>
                <Text style={{ fontWeight: '800', color: '#1B3A2D', fontSize: 16 }}>Ngày {day.day_number}</Text>
                <Text style={{ color: '#888', fontSize: 13 }}>{formatDate(day.date)}</Text>
              </View>
              {day.weather_summary?.note && (
                <Text style={{ marginLeft: 'auto', color: '#888', fontSize: 12 }}>🌤️ {day.weather_summary.note}</Text>
              )}
            </View>

            {day.items.map((item, idx) => (
              <View key={item.id} style={{
                flexDirection: 'row', gap: 12, paddingVertical: 10,
                borderBottomWidth: idx < day.items.length - 1 ? 1 : 0,
                borderBottomColor: '#f0ebe0',
              }}>
                <View style={{ alignItems: 'center', gap: 4 }}>
                  {item.start_time && <Text style={{ fontSize: 11, color: '#888', fontWeight: '600' }}>{item.start_time}</Text>}
                  <View style={{ width: 2, flex: 1, backgroundColor: '#f0ebe0', minHeight: 20 }} />
                </View>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <Text style={{ fontSize: 11, color: BRAND_COLORS.primary, fontWeight: '700', marginBottom: 2 }}>
                      {ITEM_TYPE_LABELS[item.item_type] || item.item_type}
                    </Text>
                    {/* Google Maps Direct Navigation Link */}
                    <Pressable
                      onPress={() => {
                        const mapsUrl = item.location_lat && item.location_lng
                          ? `https://www.google.com/maps/dir/?api=1&destination=${item.location_lat},${item.location_lng}`
                          : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.title + ' ' + trip.destination_city)}`;
                        if (Platform.OS === 'web') window.open(mapsUrl, '_blank');
                        else Linking.openURL(mapsUrl);
                      }}
                      style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: '#e8f5f0' }}
                    >
                      <Text style={{ color: BRAND_COLORS.primary, fontSize: 11, fontWeight: '700' }}>📍 Google Maps ↗</Text>
                    </Pressable>
                  </View>
                  <Text style={{ fontWeight: '700', color: '#1B3A2D', fontSize: 14, marginBottom: 2 }}>{item.title}</Text>
                  {item.description && <Text style={{ color: '#888', fontSize: 12 }}>{item.description}</Text>}
                  {item.estimated_cost != null && (
                    <Text style={{ color: '#0f4c5c', fontSize: 12, fontWeight: '600', marginTop: 4 }}>
                      💰 {formatCost(item.estimated_cost)}
                    </Text>
                  )}
                </View>
              </View>
            ))}
          </View>
        ))}

        {/* Footer */}
        <View style={{ alignItems: 'center', padding: 24, gap: 4 }}>
          <Text style={{ fontSize: 28 }}>🗺️</Text>
          <Text style={{ fontWeight: '800', color: '#1B3A2D', fontSize: 16 }}>ViVu Planner</Text>
          <Text style={{ color: '#888', fontSize: 13, textAlign: 'center' }}>
            Lịch trình được lập kế hoạch bởi AI thông minh
          </Text>
          <Text style={{ color: BRAND_COLORS.primary, fontSize: 13, fontWeight: '600', marginTop: 4 }}>
            {SITE_URL.replace(/^https?:\/\//, '')}
          </Text>
        </View>
      </View>
    </ScrollView>
  );
}
