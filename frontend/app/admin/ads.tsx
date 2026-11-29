import { useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AreaChart, Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal,
  PageHeader, RangeSelector, StatCard, Switch, Textarea, formatCompactNumber, useAdminToast, type AdminRange,
} from '../../components/admin/ui';
import {
  AD_MODE_LABELS, AD_SIZE_LABELS, AD_TARGETS, type AdForm, type AdRecord, type AdSize, type AdTarget,
} from '../../lib/adsApi';
import { api } from '../../lib/api';
import { pickImageNative } from '../../lib/pickImage';

const ADMIN_ADS_KEY = ['admin', 'ads'];
const ADS_SETTINGS_KEY = ['admin', 'ads-settings'];
const CLICK_VIEWS = { ads: 'Theo quảng cáo', timeline: 'Theo thời gian' };
const EMPTY_FORM: AdForm = {
  title: '', description: null, image_url: null, target_url: null,
  targets: { trips_top: 'medium' }, mode: 'random', enabled: true, redisplay_minutes: 15,
  starts_at: null, ends_at: null,
};

type Editor = { id?: string; form: AdForm; image?: { data: string; name: string } };
const TARGET_KEYS = Object.keys(AD_TARGETS) as AdTarget[];
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

function vietnamInputTime(value: string | null): string | null {
  if (!value) return null;
  return new Date(Date.parse(value) + 7 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

function errorMessage(error: unknown, fallback: string): string {
  const response = (error as { response?: { data?: { error?: string; message?: string } } })?.response?.data;
  return response?.message || response?.error || fallback;
}

function Choices<T extends string>({ options, value, onChange, compact, disabled, label }: {
  options: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
  compact?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <View className="flex-row flex-wrap gap-1" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {(Object.keys(options) as T[]).map(option => (
        <Pressable
          key={option}
          accessibilityRole="radio"
          accessibilityState={{ checked: value === option }}
          aria-checked={value === option}
          disabled={disabled}
          onPress={() => onChange(option)}
          className={`${compact ? 'min-h-9 px-2' : 'min-h-11 px-3'} justify-center rounded-lg border ${value === option ? 'border-brand-primary bg-brand-primary' : 'border-brand-line bg-white'}`}
        >
          <Text className={`text-xs font-semibold ${value === option ? 'text-white' : 'text-brand-text'}`}>{options[option]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function PositionControls({ targets, onChange, stats, disabled }: {
  targets: AdForm['targets'];
  onChange: (target: AdTarget, size: AdSize | null) => void;
  stats?: Map<AdTarget, number>;
  disabled?: boolean;
}) {
  return (
    <View className="flex-row flex-wrap gap-2">
      {TARGET_KEYS.map(target => {
        const size = targets[target];
        return (
          <View key={target} className="min-w-40 flex-1 basis-40 gap-1 rounded-xl border border-brand-line bg-slate-50 px-2 py-1.5">
            <Pressable
              accessibilityRole="checkbox" accessibilityState={{ checked: Boolean(size) }}
              aria-checked={Boolean(size)}
              accessibilityLabel={AD_TARGETS[target]} className="min-h-9 flex-row items-center gap-2"
              disabled={disabled} onPress={() => onChange(target, size ? null : 'medium')}
            >
              <Text className="text-base font-bold text-brand-primary">{size ? '☑' : '☐'}</Text>
              <Text className="shrink text-xs font-semibold text-brand-text">{AD_TARGETS[target]}</Text>
            </Pressable>
            {size && target === 'trips_top' && (
              <Choices
                compact options={AD_SIZE_LABELS} value={size} disabled={disabled}
                label={`Kích thước ${AD_TARGETS[target]}`}
                onChange={value => { if (value !== size) onChange(target, value); }}
              />
            )}
            {stats && (size || stats.has(target)) && (
              <Text className="text-[11px] text-brand-textMuted">{stats.get(target) ?? 0} lượt bấm</Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

function ScheduleInput({ label, value, onChange }: { label: string; value: string | null; onChange: (value: string) => void }) {
  return (
    <Field label={label} hint="Giờ Việt Nam (UTC+7). Có thể để trống.">
      {Platform.OS === 'web' ? (
        <input
          type="datetime-local" aria-label={label} value={value ?? ''} min="2000-01-01T00:00"
          max="9999-12-31T23:59" onChange={event => onChange(event.target.value)}
          style={{ width: '100%', minHeight: 44, padding: '8px 12px', border: '1px solid #CBD5E1', borderRadius: 12, font: 'inherit' }}
        />
      ) : (
        <Input accessibilityLabel={label} value={value ?? ''} onChangeText={onChange}
          placeholder="2026-12-01 08:00" maxLength={16} />
      )}
    </Field>
  );
}

export default function AdminAdsPage() {
  const queryClient = useQueryClient();
  const { showToast } = useAdminToast();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [clickView, setClickView] = useState<keyof typeof CLICK_VIEWS>('ads');
  const [range, setRange] = useState<AdminRange>('30d');
  const [formError, setFormError] = useState('');
  const [readingImage, setReadingImage] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AdRecord | null>(null);
  const ads = useQuery({
    queryKey: ADMIN_ADS_KEY,
    queryFn: async ({ signal }) => (await api.get<AdRecord[]>('/admin/ads', { signal })).data,
    retry: false,
  });
  const settings = useQuery({
    queryKey: ADS_SETTINGS_KEY,
    queryFn: async ({ signal }) => (await api.get<{ side_size: AdSize }>('/admin/ads/settings', { signal })).data,
    retry: false,
  });
  const trend = useQuery({
    queryKey: ['admin', 'ads-stats', range],
    queryFn: async ({ signal }) => (await api.get<{
      bucket: 'day' | 'month'; series: { date: string; value: number }[];
    }>('/admin/ads/stats', { params: { range }, signal })).data,
    enabled: clickView === 'timeline',
    retry: false,
  });
  const refreshAds = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_ADS_KEY }),
    queryClient.invalidateQueries({ queryKey: ['ads'] }),
  ]);

  const save = useMutation({
    mutationFn: ({ id, form, image }: Editor) => {
      const payload = { ...form, image_base64: image?.data };
      return id ? api.put(`/admin/ads/${id}`, payload) : api.post('/admin/ads', payload);
    },
    onSuccess: () => {
      setEditor(null);
      showToast('Đã lưu quảng cáo.', 'success');
      return refreshAds();
    },
    onError: error => setFormError(errorMessage(error, 'Không lưu được quảng cáo.')),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/ads/${id}`),
    onSuccess: () => {
      setDeleteTarget(null);
      showToast('Đã xóa quảng cáo.', 'success');
      return refreshAds();
    },
    onError: error => showToast(errorMessage(error, 'Không xóa được quảng cáo.'), 'error'),
  });
  const changePosition = useMutation({
    mutationFn: async ({ id, target, size }: { id: string; target: AdTarget; size: AdSize | null }) =>
      (await api.patch<{ targets: AdForm['targets'] }>(`/admin/ads/${id}/position`, { target, size })).data,
    onSuccess: ({ targets }, { id }) => {
      queryClient.setQueryData<AdRecord[]>(ADMIN_ADS_KEY, items => items?.map(
        ad => ad.id === id ? { ...ad, targets } : ad
      ));
      void queryClient.invalidateQueries({ queryKey: ['ads'] });
    },
    onError: error => {
      showToast(errorMessage(error, 'Không cập nhật được vị trí.'), 'error');
      void queryClient.invalidateQueries({ queryKey: ADMIN_ADS_KEY });
    },
  });
  const changeSize = useMutation({
    mutationFn: async (size: AdSize) =>
      (await api.patch<{ side_size: AdSize }>('/admin/ads/settings', { side_size: size })).data,
    onSuccess: result => {
      queryClient.setQueryData(ADS_SETTINGS_KEY, result);
      void queryClient.invalidateQueries({ queryKey: ['ads'] });
    },
    onError: error => showToast(errorMessage(error, 'Không đổi được cỡ quảng cáo.'), 'error'),
  });

  function openEditor(ad?: AdRecord) {
    setFormError('');
    if (!ad) {
      setEditor({ form: EMPTY_FORM });
      return;
    }
    const { id, advertisement_clicks, ...form } = ad;
    setEditor({ id, form: { ...form, starts_at: vietnamInputTime(form.starts_at), ends_at: vietnamInputTime(form.ends_at) } });
  }

  function updateForm<K extends keyof AdForm>(key: K, value: AdForm[K]) {
    setFormError('');
    setEditor(current => current && {
      ...current, image: key === 'image_url' ? undefined : current.image,
      form: { ...current.form, [key]: value },
    });
  }

  function chooseImage(data: string, name: string) {
    setFormError('');
    setEditor(current => current && { ...current, image: { data, name } });
  }

  function readWebImage(file?: File) {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) {
      setFormError('Chọn ảnh JPG, PNG hoặc WebP tối đa 3 MB.');
      return;
    }
    const reader = new FileReader();
    setReadingImage(true);
    reader.onload = () => {
      if (typeof reader.result === 'string') chooseImage(reader.result, file.name);
    };
    reader.onerror = () => setFormError('Không đọc được ảnh đã chọn.');
    reader.onloadend = () => setReadingImage(false);
    reader.readAsDataURL(file);
  }

  async function chooseNativeImage() {
    setReadingImage(true);
    try {
      const image = await pickImageNative();
      if (!image) return;
      if (image.base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) {
        setFormError('Chọn ảnh JPG, PNG hoặc WebP tối đa 3 MB.');
        return;
      }
      chooseImage(image.base64, image.fileName);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Không mở được thư viện ảnh.');
    } finally {
      setReadingImage(false);
    }
  }

  function closeEditor() {
    if (!save.isPending && !readingImage) setEditor(null);
  }

  const form = editor?.form;
  const now = Date.now();
  const records = ads.data ?? [];
  const activeAds = records.filter(ad => ad.enabled
    && (!ad.starts_at || Date.parse(ad.starts_at) <= now)
    && (!ad.ends_at || Date.parse(ad.ends_at) > now)).length;
  const clicksByAd = records.map(ad => ({
    id: ad.id,
    title: ad.title,
    count: (ad.advertisement_clicks ?? []).reduce((sum, click) => sum + Number(click.click_count), 0),
  })).sort((a, b) => b.count - a.count);
  const allClicks = clicksByAd.reduce((total, ad) => total + ad.count, 0);
  const largestCount = Math.max(1, clicksByAd[0]?.count ?? 0);
  const number = (value: number) => ads.isError ? '—' : value.toLocaleString('vi-VN');
  return (
    <>
      <ScrollView className="flex-1" contentContainerStyle={{ gap: 16, paddingBottom: 24 }}>
        <PageHeader
          title="Quản lý quảng cáo"
          description="Chỉnh vị trí trực tiếp trên danh sách và theo dõi lượt bấm."
          action={<>
            <Button label="Làm mới" variant="outline" onPress={() => {
              void ads.refetch();
              void settings.refetch();
              if (clickView === 'timeline') void trend.refetch();
            }} />
            <Button label="Thêm quảng cáo" onPress={() => openEditor()} />
          </>}
        />
        <View className="flex-row flex-wrap gap-3">
          <StatCard label="Tổng quảng cáo" value={number(records.length)} loading={ads.isPending} style={{ flexBasis: 135 }} />
          <StatCard label="Đủ điều kiện hiển thị" value={number(activeAds)} loading={ads.isPending} style={{ flexBasis: 135 }} />
          <StatCard label="Lượt bấm của quảng cáo hiện có" value={number(allClicks)} loading={ads.isPending} style={{ flexBasis: 135 }} />
        </View>
        <Card title="Thống kê lượt bấm">
          <View className="gap-3">
            <Choices compact options={CLICK_VIEWS} value={clickView} onChange={setClickView} label="Cách xem lượt bấm" />
            {clickView === 'ads' ? (
              <View testID="ads-click-by-ad" className="gap-2">
                {ads.isPending ? <ActivityIndicator /> : ads.isError ? (
                  <ErrorState title="Không tải được lượt bấm theo quảng cáo" onRetry={() => ads.refetch()} />
                ) : (
                  <>
                    {clicksByAd.map(ad => (
                      <View key={ad.id} className="gap-1 rounded-xl border border-brand-line/50 px-3 py-2">
                        <View className="flex-row items-center justify-between gap-3">
                          <Text className="shrink text-sm font-semibold text-brand-text" numberOfLines={2}>{ad.title}</Text>
                          <Text className="text-xs font-bold text-brand-primary">{number(ad.count)} lượt bấm</Text>
                        </View>
                        <View className="h-1.5 overflow-hidden rounded-full bg-brand-line/40">
                          <View className="h-full rounded-full bg-brand-primary" style={{ width: `${ad.count / largestCount * 100}%` }} />
                        </View>
                      </View>
                    ))}
                    <Text className="pt-1 text-sm font-bold text-brand-primary">Tổng {number(allClicks)} lượt bấm</Text>
                  </>
                )}
              </View>
            ) : (
              <View testID="ads-click-trend" className="gap-3">
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <RangeSelector value={range} onChange={setRange} />
                  {trend.data && (
                    <Text className="text-xs font-semibold text-brand-primary">
                      {trend.data.series.reduce((sum, point) => sum + point.value, 0).toLocaleString('vi-VN')} lượt có ngày trong kỳ
                    </Text>
                  )}
                </View>
                {trend.isPending ? <ActivityIndicator /> : trend.isError ? (
                  <ErrorState title="Không tải được biểu đồ" message={errorMessage(trend.error, 'Vui lòng thử lại.')} onRetry={() => trend.refetch()} />
                ) : <AreaChart data={trend.data.series} height={230} seriesName="Lượt bấm" integerTicks formatValue={formatCompactNumber} />}
                <Text className="text-xs text-brand-textMuted">
                  {trend.data?.bucket === 'month' ? 'Theo tháng' : 'Theo ngày'} theo giờ Việt Nam. Các lượt cũ chỉ có số tổng được tính ở mục Theo quảng cáo.
                </Text>
              </View>
            )}
          </View>
        </Card>
        <Card title="Cỡ quảng cáo hai bên">
          <View className="gap-2">
            <Text className="text-xs text-brand-textSoft">Dùng chung cho cả hai bên của Bảng tin và Chuyến đi.</Text>
            {settings.isPending ? <ActivityIndicator /> : settings.isError ? (
              <ErrorState title="Không tải được kích thước" message={errorMessage(settings.error, 'Vui lòng thử lại.')} onRetry={() => settings.refetch()} />
            ) : (
              <Choices options={AD_SIZE_LABELS} value={settings.data.side_size} label="Cỡ quảng cáo hai bên"
                disabled={changeSize.isPending} onChange={size => { if (size !== settings.data.side_size) changeSize.mutate(size); }} />
            )}
          </View>
        </Card>
        {ads.isPending ? <ActivityIndicator /> : ads.isError ? (
          <ErrorState title="Không tải được quảng cáo" message={errorMessage(ads.error, 'Vui lòng thử lại.')} onRetry={() => ads.refetch()} />
        ) : !ads.data.length ? (
          <EmptyState title="Chưa có quảng cáo" description="Thêm quảng cáo đầu tiên cho trang Chuyến đi hoặc Bảng tin." />
        ) : ads.data.map(ad => {
          const status = !ad.enabled ? 'Đã tắt'
            : ad.ends_at && Date.parse(ad.ends_at) <= now ? 'Đã kết thúc'
            : ad.starts_at && Date.parse(ad.starts_at) > now ? 'Đã lên lịch'
            : 'Đủ điều kiện hiển thị';
          const start = vietnamInputTime(ad.starts_at)?.replace('T', ' ') ?? 'Ngay khi bật';
          const end = vietnamInputTime(ad.ends_at)?.replace('T', ' ') ?? 'Không giới hạn';
          const stats = new Map((ad.advertisement_clicks ?? []).map(row => [row.target, row.click_count]));
          const total = [...stats.values()].reduce((sum, count) => sum + Number(count), 0);
          return (
            <Card key={ad.id}>
              <View className="flex-row flex-wrap justify-between items-start gap-3">
                <View className="grow shrink basis-48 min-w-0 gap-2">
                  <Text className="text-base font-bold text-brand-text" numberOfLines={2}>{ad.title}</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Badge label={AD_MODE_LABELS[ad.mode]} tone="brand" />
                    <Badge label={status} tone={status === 'Đủ điều kiện hiển thị' ? 'success' : 'neutral'} />
                    <Badge label={`${total.toLocaleString('vi-VN')} lượt bấm`} tone="info" />
                  </View>
                  <Text className="text-xs text-brand-textSoft">Từ {start} đến {end} · UTC+7</Text>
                  <Text className="text-xs text-brand-textSoft">Hiện lại sau khi khách tắt {ad.redisplay_minutes} phút</Text>
                </View>
                <View className="flex-row flex-wrap gap-2">
                  <Button label="Sửa nội dung" variant="outline" onPress={() => openEditor(ad)} />
                  <Button label="Xóa" variant="danger" onPress={() => setDeleteTarget(ad)} />
                </View>
              </View>
              <View className="mt-3 border-t border-brand-line pt-3">
                <PositionControls
                  targets={ad.targets} stats={stats} disabled={changePosition.isPending}
                  onChange={(target, size) => changePosition.mutate({ id: ad.id, target, size })}
                />
              </View>
            </Card>
          );
        })}
      </ScrollView>

      <Modal
        visible={Boolean(editor)} onClose={closeEditor} title={editor?.id ? 'Sửa quảng cáo' : 'Thêm quảng cáo'}
        footer={<>
          <Button label="Hủy" variant="outline" onPress={closeEditor} disabled={save.isPending || readingImage} />
          <Button label="Lưu quảng cáo" loading={save.isPending} disabled={readingImage} onPress={() => editor && save.mutate(editor)} />
        </>}
      >
        {form && (
          <>
            <Field label="Tiêu đề" required>
              <Input accessibilityLabel="Tiêu đề" value={form.title} maxLength={120} onChangeText={value => updateForm('title', value)} />
            </Field>
            <Field label="Mô tả">
              <Textarea accessibilityLabel="Mô tả" value={form.description ?? ''} maxLength={300} onChangeText={value => updateForm('description', value)} />
            </Field>
            <Field label="Ảnh quảng cáo" hint="JPG, PNG hoặc WebP, tối đa 3 MB. Có thể tải ảnh lên hoặc dùng URL.">
              {Platform.OS === 'web' ? (
                <input type="file" aria-label="Tải ảnh quảng cáo" accept="image/jpeg,image/png,image/webp"
                  style={{ width: '100%', font: 'inherit' }} disabled={save.isPending || readingImage}
                  onChange={event => {
                    readWebImage(event.currentTarget.files?.[0]);
                    event.currentTarget.value = '';
                  }} />
              ) : <Button label="Chọn ảnh" variant="outline" onPress={chooseNativeImage} disabled={save.isPending || readingImage} />}
              {editor?.image && (
                <View className="flex-row items-center gap-3">
                  <Text className="flex-1 text-xs text-brand-text" numberOfLines={1}>{editor.image.name}</Text>
                  <Button label="Bỏ ảnh vừa chọn" size="sm" variant="outline" onPress={() => setEditor(current => current && { ...current, image: undefined })} />
                </View>
              )}
              {(editor?.image?.data || form.image_url) && (
                <Image source={{ uri: editor?.image?.data || form.image_url! }} resizeMode="contain"
                  accessibilityLabel="Xem trước ảnh quảng cáo" style={{ width: '100%', height: 100 }} />
              )}
              <Input accessibilityLabel="URL ảnh" value={form.image_url ?? ''} maxLength={2048}
                placeholder="https://…" autoCapitalize="none" keyboardType="url" onChangeText={value => updateForm('image_url', value)} />
            </Field>
            <Field label="Liên kết khi bấm">
              <Input accessibilityLabel="Liên kết khi bấm" value={form.target_url ?? ''} maxLength={2048}
                placeholder="https://…" autoCapitalize="none" keyboardType="url" onChangeText={value => updateForm('target_url', value)} />
            </Field>
            <Field label="Vị trí" hint="Có thể chọn nhiều vị trí. Cỡ hai bên dùng chung trong phần quản lý.">
              <PositionControls targets={form.targets} onChange={(target, size) => {
                const targets = { ...form.targets };
                if (size) targets[target] = size;
                else delete targets[target];
                updateForm('targets', targets);
              }} />
            </Field>
            <Field label="Chế độ" hint="Cố định được ưu tiên tại cùng vị trí. Nếu trùng lịch, ưu tiên quảng cáo bắt đầu muộn hơn, rồi đến quảng cáo tạo mới hơn.">
              <Choices options={AD_MODE_LABELS} value={form.mode} onChange={value => updateForm('mode', value)} />
            </Field>
            <ScheduleInput label="Bắt đầu" value={form.starts_at} onChange={value => updateForm('starts_at', value)} />
            <ScheduleInput label="Kết thúc" value={form.ends_at} onChange={value => updateForm('ends_at', value)} />
            <Field label="Hiện lại sau khi khách tắt (phút)" hint="Áp dụng cho quảng cáo này trên cả hai trang. Từ 1 đến 1440 phút.">
              <Input accessibilityLabel="Hiện lại sau khi khách tắt (phút)" keyboardType="number-pad" maxLength={4}
                value={form.redisplay_minutes ? String(form.redisplay_minutes) : ''}
                onChangeText={value => { if (/^\d{0,4}$/.test(value)) updateForm('redisplay_minutes', Number(value)); }} />
            </Field>
            <Switch label="Bật hiển thị" value={form.enabled} onValueChange={value => updateForm('enabled', value)} />
            {formError ? <Text accessibilityRole="alert" className="text-sm text-red-700">{formError}</Text> : null}
          </>
        )}
      </Modal>
      <ConfirmDialog
        visible={Boolean(deleteTarget)} title="Xóa quảng cáo"
        message={`Bạn muốn xóa quảng cáo “${deleteTarget?.title ?? ''}”?`}
        confirmText="Xóa" isDestructive loading={remove.isPending}
        onCancel={() => setDeleteTarget(null)} onConfirm={() => deleteTarget && remove.mutate(deleteTarget.id)}
      />
    </>
  );
}
