import React, { useState, useContext } from 'react';
import { View, Text, Pressable, Image, Linking, Platform, TextInput } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { X, ExternalLink, Plus, MapPin, Clock, DollarSign, Sparkles } from 'lucide-react-native';

export interface PlaceItem {
  id: string;
  name: string;
  category: 'dining' | 'cafe' | 'hotel' | 'attraction' | string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  price_level?: number;
  estimated_cost?: number | null;
  opening_hours?: string;
  social_review_quote?: string;
  social_review_url?: string;
  google_map_url?: string;
  rating?: number;
  image_url?: string;
  partner_id?: string;
  is_partner?: boolean;
  is_pro_partner?: boolean;
  pro_badge?: string;
  source?: string;
  i18n?: Record<string, any>;
  location_verified?: boolean;
  coordinate_source?: string;
  duration_minutes?: number;
  original_price?: number | string | null;
}

export function isProLocalPlace(place: PlaceItem): boolean {
  return Boolean(place.partner_id || place.is_partner || place.is_pro_partner || place.source === 'admin_partner' || place.i18n?.partner_id || place.i18n?.is_partner || place.i18n?.is_pro_partner || place.i18n?.source === 'admin_partner');
}

export const UNKNOWN_PLACE_PRICE = 'Chưa có mốc tham khảo';

export function formatPlaceCost(cost: number | null | undefined): string {
  return cost == null ? UNKNOWN_PLACE_PRICE : cost.toLocaleString('vi-VN') + ' đ';
}

export function formatPlacePrice(place: Pick<PlaceItem, 'estimated_cost' | 'original_price' | 'i18n'>): string {
  const reference = place.original_price ?? place.i18n?.original_price;
  if (typeof reference === 'number' && Number.isFinite(reference)) return formatPlaceCost(reference);
  if (typeof reference === 'string' && /^(?:miễn phí|\d)[^<>&]*$/i.test(reference.trim())) return reference.trim();
  return formatPlaceCost(place.estimated_cost);
}

export function withoutLegacyGeneratedPrice<T extends Pick<PlaceItem, 'id' | 'estimated_cost' | 'original_price' | 'i18n'>>(place: T): T {
  if (typeof place.id !== 'string') return place;
  if (/^p_[a-z0-9]+_(dining|cafe|hotel|attraction|experience)_/.test(place.id)
    || (place.id.startsWith('partner_') && place.original_price == null && place.i18n?.original_price == null)) {
    return place.estimated_cost == null ? place : { ...place, estimated_cost: null };
  }
  return place;
}

interface PlacePopupProps {
  place: PlaceItem | null;
  onClose: () => void;
  onAddToCart: (place: PlaceItem, option: 'auto' | 'manual', customCost?: number | null) => void;
}

export default function PlacePopup({ place, onClose, onAddToCart }: PlacePopupProps) {
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const [pricingOption, setPricingOption] = useState<'auto' | 'manual'>('auto');
  const [customCost, setCustomCost] = useState<string>('');

  if (!place) return null;

  const costValue = place.estimated_cost ?? null;

  const handleOpenGoogleMaps = () => {
    const url = place.google_map_url || (place.lat && place.lng ? `https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lng}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place.name + ' ' + place.address)}`);
    if (Platform.OS === 'web') {
      window.open(url, '_blank');
    } else {
      Linking.openURL(url);
    }
  };

  const handleOpenSocialReview = () => {
    if (place.social_review_url) {
      if (Platform.OS === 'web') {
        window.open(place.social_review_url, '_blank');
      } else {
        Linking.openURL(place.social_review_url);
      }
    }
  };

  const handleConfirmAdd = () => {
    const manualAmount = customCost.replace(/\D/g, '');
    const finalCost = pricingOption === 'manual' && manualAmount ? Number(manualAmount) : costValue;
    onAddToCart(place, pricingOption, finalCost);
  };

  const getCategoryColor = (cat: string) => {
    switch (cat) {
      case 'dining': return '#B23B3B'; // 🔴 Đỏ (Ăn uống)
      case 'cafe': return '#F0B255';   // 🟡 Vàng (Cafe)
      case 'hotel': return '#2563EB';  // 🔵 Xanh (Khách sạn)
      case 'attraction': return '#8B5CF6'; // 🟣 Tím (Vui chơi)
      default: return '#0f4c5c';
    }
  };

  const catColor = getCategoryColor(place.category);

  return (
    <View
      style={{
        position: 'absolute',
        bottom: 20 + insets.bottom,
        left: 20,
        right: 20,
        maxWidth: 420,
        alignSelf: 'center',
        backgroundColor: '#FFFFFF',
        borderRadius: 20,
        padding: 18,
        borderWidth: 1,
        borderColor: 'rgba(27,36,32,0.12)',
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.15,
        shadowRadius: 24,
        zIndex: 1000,
        gap: 12,
      }}
    >
      {/* Header */}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 100, backgroundColor: `${catColor}15` }}>
              <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 11, color: catColor, textTransform: 'uppercase' }}>
                {place.category === 'dining' ? '🔴 Ăn uống' : place.category === 'cafe' ? '🟡 Cafe' : place.category === 'hotel' ? '🔵 Khách sạn' : '🟣 Vui chơi'}
              </Text>
            </View>
            {isProLocalPlace(place) && (
              <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 100, backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B' }}>
                <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 11, color: '#B45309' }}>
                  Dữ liệu Pro
                </Text>
              </View>
            )}
          </View>
          <Text style={{ fontFamily: 'Lora_700Bold', fontSize: 17, color: '#1B2420' }}>
            {place.name}
          </Text>
        </View>

        <Pressable onPress={onClose} style={{ padding: 4 }}>
          <X size={18} color="#6E7B70" />
        </Pressable>
      </View>

      {/* Address & Hours */}
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <MapPin size={14} color="#6E7B70" />
          <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#6E7B70', flex: 1 }}>
            {place.address}
          </Text>
        </View>

        {place.opening_hours && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Clock size={14} color="#6E7B70" />
            <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#6E7B70' }}>
              Giờ mở cửa: {place.opening_hours}
            </Text>
          </View>
        )}
      </View>

      {/* TikTok / Social Review Quote */}
      {place.social_review_quote && (
        <Pressable
          onPress={handleOpenSocialReview}
          style={({ pressed }) => [{
            padding: 10,
            borderRadius: 12,
            backgroundColor: '#F3ECDC',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            opacity: pressed ? 0.8 : 1,
          }]}
        >
          <Sparkles size={14} color="#0c77b0" />
          <Text style={{ fontFamily: 'BeVietnamPro_400Regular_Italic', fontSize: 12, color: '#1B2420', flex: 1 }}>
            "{place.social_review_quote}"
          </Text>
          <ExternalLink size={14} color="#0c77b0" />
        </Pressable>
      )}

      {/* Price & Google Maps Action */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 6, borderTopWidth: 1, borderTopColor: 'rgba(27,36,32,0.08)' }}>
        <View>
          <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 11, color: '#6E7B70' }}>Giá ước tính</Text>
          <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 15, color: '#0f4c5c' }}>
            {formatPlacePrice(place)}
          </Text>
        </View>

        <Pressable
          onPress={handleOpenGoogleMaps}
          style={({ pressed }) => [{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 100,
            backgroundColor: 'rgba(15,76,92,0.1)',
            opacity: pressed ? 0.8 : 1,
          }]}
        >
          <ExternalLink size={13} color="#0f4c5c" />
          <Text style={{ fontFamily: 'BeVietnamPro_600SemiBold', fontSize: 12, color: '#0f4c5c' }}>
            Xem Google Maps
          </Text>
        </Pressable>
      </View>

      {/* Pricing Option Selector */}
      <View style={{ gap: 8, paddingTop: 6 }}>
        <Text style={{ fontFamily: 'BeVietnamPro_600SemiBold', fontSize: 12, color: '#1B2420' }}>
          Tùy chọn giá khi thêm giỏ:
        </Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Pressable
            onPress={() => setPricingOption('auto')}
            style={{
              flex: 1,
              paddingVertical: 7,
              borderRadius: 8,
              alignItems: 'center',
              backgroundColor: pricingOption === 'auto' ? '#0f4c5c' : 'rgba(27,36,32,0.06)',
            }}
          >
            <Text style={{ fontFamily: 'BeVietnamPro_600SemiBold', fontSize: 12, color: pricingOption === 'auto' ? '#FFFFFF' : '#1B2420' }}>
              Giá tham khảo
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setPricingOption('manual')}
            style={{
              flex: 1,
              paddingVertical: 7,
              borderRadius: 8,
              alignItems: 'center',
              backgroundColor: pricingOption === 'manual' ? '#0f4c5c' : 'rgba(27,36,32,0.06)',
            }}
          >
            <Text style={{ fontFamily: 'BeVietnamPro_600SemiBold', fontSize: 12, color: pricingOption === 'manual' ? '#FFFFFF' : '#1B2420' }}>
              Tự nhập tiền
            </Text>
          </Pressable>
        </View>

        {pricingOption === 'manual' && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#6E7B70' }}>Số tiền dự kiến:</Text>
            <TextInput
              value={customCost}
              onChangeText={setCustomCost}
              placeholder={costValue != null ? String(costValue) : 'Nhập chi phí'}
              keyboardType="numeric"
              style={{
                flex: 1,
                backgroundColor: '#F3ECDC',
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 4,
                fontFamily: 'BeVietnamPro_600SemiBold',
                fontSize: 13,
                color: '#1B2420',
              }}
            />
            <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#6E7B70' }}>đ</Text>
          </View>
        )}
      </View>

      {/* Add To Cart Button */}
      <Pressable
        testID="btn-confirm-add-popup"
        onPress={handleConfirmAdd}
        style={({ pressed }) => [{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          paddingVertical: 11,
          borderRadius: 100,
          backgroundColor: '#0c77b0',
          opacity: pressed ? 0.9 : 1,
        }]}
      >
        <Plus size={16} color="#FFFFFF" />
        <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 14, color: '#FFFFFF' }}>
          Thêm vào giỏ chuyến đi
        </Text>
      </Pressable>
    </View>
  );
}
