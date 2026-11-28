import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { BRAND_COLORS } from '../../constants';

const dayNames = ['CN', 'Th 2', 'Th 3', 'Th 4', 'Th 5', 'Th 6', 'Th 7'];
const asYmd = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map((part) => String(part).padStart(2, '0')).join('-');
const monthLabel = new Intl.DateTimeFormat('vi-VN', { month: 'long', year: 'numeric' });

export default function TripDateRange({ start, end, today, onChange }: {
  start: string; end: string; today: string; onChange: (start: string, end: string) => void;
}) {
  const [month, setMonth] = useState(() => new Date((start || today) + 'T12:00:00'));
  const [pickingEnd, setPickingEnd] = useState(false);
  const firstDay = new Date(month.getFullYear(), month.getMonth(), 1);
  const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const lastPreviousMonth = asYmd(new Date(month.getFullYear(), month.getMonth(), 0));
  const cells = Array.from({ length: Math.ceil((firstDay.getDay() + lastDay.getDate()) / 7) * 7 }, (_, i) =>
    new Date(month.getFullYear(), month.getMonth(), i - firstDay.getDay() + 1));
  const chooseDay = (day: string) => {
    if (pickingEnd && day >= start) {
      onChange(start, day);
      setPickingEnd(false);
    } else {
      onChange(day, day);
      setPickingEnd(true);
    }
  };

  return (
    <View className="gap-2">
      <Text className="text-sm font-bold text-brand-textSoft">Ngày đi và ngày về</Text>
      <Text className="text-xs text-brand-textSoft">{pickingEnd ? 'Chọn ngày về' : 'Chọn ngày đi để đổi khoảng ngày'}</Text>
      <View className="rounded-2xl border border-brand-line bg-brand-bg px-3 py-2">
        <View className="flex-row items-center justify-between pb-2">
          <Pressable accessibilityRole="button" accessibilityLabel="Tháng trước" disabled={lastPreviousMonth < today}
            onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} style={{ padding: 8, opacity: lastPreviousMonth < today ? 0.3 : 1 }}>
            <ChevronLeft size={18} color={BRAND_COLORS.primary} />
          </Pressable>
          <Text className="text-sm font-bold text-brand-primary">{monthLabel.format(firstDay)}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Tháng sau"
            onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} style={{ padding: 8 }}>
            <ChevronRight size={18} color={BRAND_COLORS.primary} />
          </Pressable>
        </View>
        <View className="flex-row">
          {dayNames.map((day) => <Text key={day} className="flex-1 text-center text-xs text-brand-textSoft">{day}</Text>)}
        </View>
        {Array.from({ length: cells.length / 7 }, (_, week) => (
          <View key={week} className="flex-row py-0.5">
            {cells.slice(week * 7, week * 7 + 7).map((date) => {
              const day = asYmd(date);
              const edge = day === start || day === end;
              const inRange = day >= start && day <= end;
              const disabled = day < today || date.getMonth() !== month.getMonth();
              return (
                <Pressable key={day} testID={'trip-date-' + day} accessibilityRole="button" accessibilityLabel={day}
                  accessibilityState={{ selected: inRange, disabled }} disabled={disabled} onPress={() => chooseDay(day)}
                  style={{ flex: 1, minHeight: 34, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: edge ? BRAND_COLORS.primary : inRange ? '#D6E8EC' : 'transparent',
                    borderRadius: edge ? 16 : 0, opacity: disabled ? 0.35 : 1 }}>
                  <Text style={{ color: edge ? '#FFFFFF' : BRAND_COLORS.text, fontWeight: edge ? '800' : '500' }}>{date.getDate()}</Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
      <Text className="text-xs font-semibold text-brand-primary" testID="trip-date-range">{start.split('-').reverse().join('/')} – {end.split('-').reverse().join('/')}</Text>
    </View>
  );
}
