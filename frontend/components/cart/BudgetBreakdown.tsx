import React from 'react';
import { Text, TextInput, View } from 'react-native';

const CATEGORIES = {
  transport: 'Di chuyển',
  accommodation: 'Khách sạn',
  dining: 'Ăn uống',
  cafe: 'Cà phê & Điểm ngắm',
  entertainment: 'Vui chơi & Vé',
};

export type BudgetBreakdownData = Record<keyof typeof CATEGORIES, number>;

export function getBudgetTotal(breakdown: BudgetBreakdownData) {
  return Object.values(breakdown).reduce((total, amount) => total + amount, 0);
}

export default function BudgetBreakdown({ breakdown, onChange }: {
  breakdown: BudgetBreakdownData;
  onChange: (value: BudgetBreakdownData) => void;
}) {
  return (
    <View className="gap-4">
      {(Object.keys(CATEGORIES) as Array<keyof BudgetBreakdownData>).map((key) => (
        <View key={key} className="gap-1">
          <Text className="text-sm font-bold text-brand-textSoft">{CATEGORIES[key]}</Text>
          <TextInput
            testID={'budget-' + key}
            accessibilityLabel={CATEGORIES[key]}
            value={breakdown[key] ? breakdown[key].toLocaleString('vi-VN') : ''}
            onChangeText={(text) => onChange({ ...breakdown, [key]: Number(text.replace(/\D/g, '')) || 0 })}
            keyboardType="numeric"
            maxLength={15}
            className="px-4 py-3 rounded-xl border border-brand-line text-sm bg-brand-bg text-brand-text"
            placeholder="0 đ"
          />
        </View>
      ))}
      <View className="flex-row justify-between gap-4 border-t border-brand-line pt-4">
        <Text className="text-sm font-bold text-brand-text">Tổng ngân sách</Text>
        <Text testID="budget-total" className="text-base font-extrabold text-brand-primary">
          {getBudgetTotal(breakdown).toLocaleString('vi-VN')} đ
        </Text>
      </View>
    </View>
  );
}
