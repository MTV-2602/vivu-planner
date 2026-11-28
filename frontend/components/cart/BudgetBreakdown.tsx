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

export default function BudgetBreakdown({ breakdown, onChange, total, onTotalChange }: {
  breakdown: BudgetBreakdownData;
  onChange: (value: BudgetBreakdownData) => void;
  total: number | null;
  onTotalChange: (value: number | null) => void;
}) {
  const [editingTotal, setEditingTotal] = React.useState(false);
  const allocated = getBudgetTotal(breakdown);
  const unallocated = total === null ? 0 : total - allocated;

  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text className="text-sm font-bold text-brand-text">Tổng ngân sách</Text>
        <TextInput
          testID="budget-total"
          accessibilityLabel="Tổng ngân sách"
          value={total !== null ? total.toLocaleString('vi-VN') : !editingTotal && allocated > 0 ? allocated.toLocaleString('vi-VN') : ''}
          onFocus={() => setEditingTotal(true)}
          onBlur={() => setEditingTotal(false)}
          onChangeText={(text) => {
            const digits = text.replace(/\D/g, '');
            onTotalChange(digits ? Number(digits) : null);
          }}
          keyboardType="numeric"
          maxLength={15}
          className="px-4 py-3 rounded-xl border border-brand-line text-sm bg-brand-bg text-brand-text"
          placeholder="Ví dụ 3.000.000 đ"
        />
        <Text className="text-xs text-brand-textSoft">Bạn có thể chỉ nhập tổng hoặc điền các khoản bên dưới để tự cộng.</Text>
      </View>
      <Text className="text-sm font-bold text-brand-text">Phân bổ theo hạng mục (tùy chọn)</Text>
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
      {total !== null && (
        <Text testID="budget-unallocated" className={unallocated < 0 ? 'text-sm text-red-700' : 'text-sm text-brand-textSoft'}>
          {unallocated < 0 ? 'Đã phân bổ vượt ' : 'Chưa phân bổ '}{Math.abs(unallocated).toLocaleString('vi-VN')} đ
        </Text>
      )}
    </View>
  );
}
