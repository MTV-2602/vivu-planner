import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const AD_PAGE_LABELS = { trips: 'Chuyến đi', feed: 'Bảng tin' };
export const AD_POSITION_LABELS = { top: 'Đầu trang', left: 'Bên trái', right: 'Bên phải' };
export const AD_MODE_LABELS = { random: 'Ngẫu nhiên', fixed: 'Cố định' };
export const AD_SIZE_LABELS = { small: 'Nhỏ', medium: 'Vừa', large: 'Lớn' };
export const AD_TARGETS = {
  trips_top: 'Chuyến đi · Đầu trang',
  trips_left: 'Chuyến đi · Bên trái',
  trips_right: 'Chuyến đi · Bên phải',
  feed_left: 'Bảng tin · Bên trái',
  feed_right: 'Bảng tin · Bên phải',
};

export type AdPage = keyof typeof AD_PAGE_LABELS;
export type AdPosition = keyof typeof AD_POSITION_LABELS;
export type AdSize = keyof typeof AD_SIZE_LABELS;
export type AdTarget = keyof typeof AD_TARGETS;
type AdContent = {
  id: string;
  title: string;
  description: string | null;
  image_url: string | null;
};
export type AdCreative = AdContent & {
  size: AdSize;
  mode: keyof typeof AD_MODE_LABELS;
  can_click: boolean;
  redisplay_minutes: number;
};
export type AdForm = Omit<AdContent, 'id'> & {
  targets: Partial<Record<AdTarget, AdSize>>;
  target_url: string | null;
  mode: keyof typeof AD_MODE_LABELS;
  enabled: boolean;
  redisplay_minutes: number;
  starts_at: string | null;
  ends_at: string | null;
};
export type AdRecord = AdForm & {
  id: string;
  advertisement_clicks: { target: AdTarget; click_count: number }[];
};

export function adClickUrl(page: AdPage, position: AdPosition, id: string) {
  return api.getUri({ url: `/ads/${page}/${position}/${encodeURIComponent(id)}/click` });
}

type PageAds = {
  placements: Partial<Record<AdPosition, AdCreative>>;
  alternatives: Partial<Record<AdPosition, AdCreative[]>>;
  refreshAfterMs: number;
  sideSize: AdSize;
};

export function usePageAds(page: AdPage) {
  const { data, isError } = useQuery({
    queryKey: ['ads', page],
    queryFn: async ({ signal }) => (await api.get<PageAds>(`/ads/${page}`, { signal })).data,
    refetchOnMount: 'always',
    refetchInterval: query => query.state.error ? 60_000 : query.state.data?.refreshAfterMs ?? 60_000,
    retry: false,
  });
  return isError ? undefined : data;
}
