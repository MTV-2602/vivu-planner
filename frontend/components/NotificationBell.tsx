import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../hooks/useAuth';
import { api } from '../lib/api';
import notify from '../lib/notify';
import { WEB_THEME } from '../lib/webAppearance';
import Modal from './admin/ui/Modal';
import Button from './admin/ui/Button';

type Notice = {
  id: string;
  kind: 'announcement' | 'welcome' | 'pro_trial';
  title: string;
  body: string;
  published_at: string;
  read_at: string | null;
};
type InboxPage = { items: Notice[]; unreadCount: number; hasMore: boolean };

export default function NotificationBell({ light = false }: { light?: boolean }) {
  const { user } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const key = ['notification-inbox', user?.id];
  const inbox = useInfiniteQuery({
    queryKey: key,
    enabled: Boolean(user?.id),
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => (await api.get<InboxPage>('/notifications', {
      params: { offset: pageParam }, signal,
    })).data,
    getNextPageParam: (page, _pages, offset) => page.hasMore ? offset + page.items.length : undefined,
    staleTime: 15_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const seen = useMutation({
    mutationFn: (id: string | null) => api.post('/notifications/read', { id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
    onError: () => notify.error('Không đánh dấu được thông báo. Vui lòng thử lại.'),
  });
  const count = inbox.data?.pages[0]?.unreadCount ?? 0;
  const notices = [...new Map(inbox.data?.pages.flatMap(page => page.items).map(item => [item.id, item]) ?? []).values()];
  if (!user) return null;

  return (
    <>
      <Pressable accessibilityRole="button"
        accessibilityLabel={count ? `Thông báo, ${count} chưa đọc` : 'Thông báo'}
        onPress={() => {
          setOpen(true);
          void inbox.refetch();
        }}
        className="relative h-9 w-9 shrink-0 items-center justify-center rounded-full"
        style={{ backgroundColor: light ? 'rgba(255,255,255,0.13)' : WEB_THEME.page }}
      >
        <Bell size={18} color={light ? '#fff' : WEB_THEME.primary} />
        {count > 0 && (
          <View className="absolute -right-0.5 -top-0.5 min-w-4 items-center rounded-full bg-red-700 px-1">
            <Text className="text-[9px] font-bold text-white">{count > 99 ? '99+' : count}</Text>
          </View>
        )}
      </Pressable>
      <Modal visible={open} onClose={() => setOpen(false)} title="Thông báo">
        {count > 0 && (
          <View className="items-start">
            <Button label="Đánh dấu tất cả đã đọc" size="sm" variant="outline"
              disabled={seen.isPending} onPress={() => seen.mutate(null)} />
          </View>
        )}
        {inbox.isPending ? <ActivityIndicator /> : inbox.isError ? (
          <View className="items-start gap-2">
            <Text className="text-sm text-brand-text">Không tải được thông báo.</Text>
            <Button label="Thử lại" variant="outline" size="sm" onPress={() => inbox.refetch()} />
          </View>
        ) : notices.length === 0 ? (
          <Text className="text-sm text-brand-textSoft">Bạn chưa có thông báo.</Text>
        ) : notices.map(item => (
          <View key={item.id} className="gap-2 rounded-xl border border-brand-line p-3"
            style={{ backgroundColor: item.read_at ? WEB_THEME.card : WEB_THEME.page }}>
            <View className="flex-row items-start justify-between gap-2">
              <Text className="flex-1 text-sm font-bold text-brand-text">{item.title}</Text>
              {!item.read_at && <View accessibilityLabel="Chưa đọc" className="mt-1 h-2 w-2 rounded-full bg-brand-accent" />}
            </View>
            <Text className="text-sm text-brand-textSoft">{item.body}</Text>
            {item.kind === 'welcome' && (
              <View className="items-start">
                <Button label="Mở hồ sơ để liên kết" size="sm" onPress={() => {
                  if (!item.read_at && !seen.isPending) seen.mutate(item.id);
                  setOpen(false);
                  router.push('/profile');
                }} />
              </View>
            )}
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text className="text-xs text-brand-textMuted">
                {new Date(item.published_at).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
              </Text>
              {!item.read_at && (
                <Button label="Đánh dấu đã đọc" variant="outline" size="sm" disabled={seen.isPending}
                  onPress={() => seen.mutate(item.id)} />
              )}
            </View>
          </View>
        ))}
        {inbox.hasNextPage && (
          <Button label="Tải thêm" variant="outline" loading={inbox.isFetchingNextPage} onPress={() => inbox.fetchNextPage()} />
        )}
      </Modal>
    </>
  );
}
