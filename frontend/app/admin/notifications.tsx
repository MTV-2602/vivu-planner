import { useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal,
  PageHeader, Switch, Textarea, useAdminToast,
} from '../../components/admin/ui';
import { api } from '../../lib/api';

type Announcement = {
  id: string;
  title: string;
  body: string;
  published_at: string | null;
};
type Editor = { id?: string; title: string; body: string; published: boolean };
const key = ['admin', 'announcements'];
const empty: Editor = { title: '', body: '', published: false };

function errorText(error: unknown, fallback: string) {
  const response = (error as { response?: { data?: { error?: string; message?: string } } })?.response?.data;
  return response?.message || response?.error || fallback;
}

export default function AdminNotificationsPage() {
  const queryClient = useQueryClient();
  const { showToast } = useAdminToast();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [selected, setSelected] = useState<Announcement | null>(null);
  const [formError, setFormError] = useState('');
  const list = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => (await api.get<Announcement[]>('/admin/announcements', { signal })).data,
    retry: false,
  });
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: key }),
    queryClient.invalidateQueries({ queryKey: ['notification-inbox'] }),
  ]);
  const save = useMutation({
    mutationFn: ({ id, ...data }: Editor) => id
      ? api.put(`/admin/announcements/${id}`, data)
      : api.post('/admin/announcements', data),
    onSuccess: () => {
      setEditor(null);
      showToast('Đã lưu thông báo.', 'success');
      return refresh();
    },
    onError: error => setFormError(errorText(error, 'Không lưu được thông báo.')),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/announcements/${id}`),
    onSuccess: () => {
      setSelected(null);
      showToast('Đã xóa thông báo.', 'success');
      return refresh();
    },
    onError: error => showToast(errorText(error, 'Không xóa được thông báo.'), 'error'),
  });

  const open = (notice?: Announcement) => {
    setFormError('');
    setEditor(notice ? { id: notice.id, title: notice.title, body: notice.body, published: Boolean(notice.published_at) } : empty);
  };
  const close = () => { if (!save.isPending) setEditor(null); };
  const update = (patch: Partial<Editor>) => {
    setFormError('');
    setEditor(current => current && { ...current, ...patch });
  };

  return (
    <>
      <ScrollView className="flex-1" contentContainerStyle={{ gap: 16, paddingBottom: 24 }}>
        <PageHeader title="Quản lý thông báo"
          description="Soạn và đăng thông báo cập nhật vào hộp thông báo của người dùng."
          action={<Button label="Tạo thông báo" onPress={() => open()} />} />
        {list.isPending ? <ActivityIndicator /> : list.isError ? (
          <ErrorState title="Không tải được thông báo" message={errorText(list.error, 'Vui lòng thử lại.')} onRetry={() => list.refetch()} />
        ) : !list.data.length ? (
          <EmptyState title="Chưa có thông báo hệ thống" description="Tạo thông báo đầu tiên để lưu nháp hoặc đăng ngay." />
        ) : list.data.map(notice => (
          <Card key={notice.id}>
            <View className="flex-row flex-wrap items-start justify-between gap-3">
              <View className="grow shrink basis-52 min-w-0 gap-2">
                <Text className="text-base font-bold text-brand-text">{notice.title}</Text>
                <Badge label={notice.published_at ? 'Đã đăng' : 'Bản nháp'} tone={notice.published_at ? 'success' : 'neutral'} />
                <Text className="text-sm text-brand-textSoft" numberOfLines={3}>{notice.body}</Text>
                {notice.published_at && (
                  <Text className="text-xs text-brand-textMuted">
                    {new Date(notice.published_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
                  </Text>
                )}
              </View>
              <View className="flex-row gap-2">
                <Button label="Sửa" variant="outline" onPress={() => open(notice)} />
                <Button label="Xóa" variant="danger" onPress={() => setSelected(notice)} />
              </View>
            </View>
          </Card>
        ))}
      </ScrollView>
      <Modal visible={Boolean(editor)} onClose={close} title={editor?.id ? 'Sửa thông báo' : 'Tạo thông báo'}
        footer={<>
          <Button label="Hủy" variant="outline" disabled={save.isPending} onPress={close} />
          <Button label={editor?.published ? 'Lưu và đăng' : 'Lưu bản nháp'} loading={save.isPending}
            onPress={() => editor && save.mutate(editor)} />
        </>}>
        {editor && (
          <>
            <Field label="Tiêu đề" required>
              <Input accessibilityLabel="Tiêu đề" value={editor.title} maxLength={120} onChangeText={title => update({ title })} />
            </Field>
            <Field label="Nội dung" required>
              <Textarea accessibilityLabel="Nội dung" value={editor.body} maxLength={2000} onChangeText={body => update({ body })} />
            </Field>
            <Switch label="Đăng cho người dùng" value={editor.published} onValueChange={published => update({ published })} />
            {formError ? <Text accessibilityRole="alert" className="text-sm text-red-700">{formError}</Text> : null}
          </>
        )}
      </Modal>
      <ConfirmDialog visible={Boolean(selected)} title="Xóa thông báo" message={`Xóa “${selected?.title ?? ''}”?`}
        isDestructive confirmText="Xóa" loading={remove.isPending} onCancel={() => setSelected(null)}
        onConfirm={() => selected && remove.mutate(selected.id)} />
    </>
  );
}
