import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { useAdminActivityTrend } from '../../lib/adminApi';
import { AdminRange, AreaChart, Button, Card, ErrorState, RangeSelector, formatCompactNumber } from './ui';

export default function AdminActivityTrend({ metric }: { metric: 'newUsers' | 'newTrips' }) {
  const [range, setRange] = useState<AdminRange>('30d');
  const [compare, setCompare] = useState(false);
  const { data, isPending, isError, refetch } = useAdminActivityTrend(range);
  const isUsers = metric === 'newUsers';
  const seriesName = isUsers ? 'Người dùng mới' : 'Chuyến đi mới';
  const secondaryName = isUsers ? 'Chuyến đi mới' : 'Người dùng mới';
  const series = data?.series.map(point => ({
    date: point.date,
    value: point[metric],
    secondaryValue: isUsers ? point.newTrips : point.newUsers,
  })) ?? [];

  return (
    <Card
      title={isUsers ? 'Xu hướng đăng ký theo thời gian' : 'Xu hướng tạo chuyến đi theo thời gian'}
      subtitle={data?.bucket === 'month' ? 'Thống kê theo tháng' : 'Thống kê theo ngày'}
    >
      <View className="mb-3 flex-row flex-wrap items-center justify-between gap-2">
        <RangeSelector value={range} onChange={setRange} />
        <Button size="sm" variant={compare ? 'primary' : 'outline'}
          label={isUsers ? '+ Chuyến đi' : '+ Người dùng'} onPress={() => setCompare(value => !value)} />
      </View>
      {isError ? (
        <ErrorState title="Không tải được biểu đồ" onRetry={() => void refetch()} />
      ) : isPending ? (
        <View className="h-[260px] items-center justify-center">
          <Text accessibilityLiveRegion="polite" className="text-sm text-brand-textSoft">Đang tải dữ liệu…</Text>
        </View>
      ) : (
        <AreaChart data={series} height={260} seriesName={seriesName} showSecondary={compare} sharedScale
          secondarySeriesName={secondaryName} formatValue={value => formatCompactNumber(Math.round(value))} />
      )}
    </Card>
  );
}
