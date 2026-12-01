import { useEffect, useReducer, useState, type ReactNode } from 'react';
import { Image, Linking, Platform, Pressable, Text, View, useWindowDimensions, type ViewProps, type ViewStyle } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Megaphone, X } from 'lucide-react-native';
import { WEB_THEME } from '../../lib/webAppearance';
import { adClickUrl, usePageAds, type AdCreative, type AdPage, type AdPosition } from '../../lib/adsApi';

const STORAGE_PREFIX = 'vivu-dismissed-ad-positions';
const TOP_WIDTH = { small: 340, medium: 440, large: 560 };
const TOP_IMAGE_WIDTH = { small: 48, medium: 56, large: 68 };
const SIDE_WIDTH = { small: 156, medium: 232, large: 320 };

function AdImage({ url, width, height, side }: { url: string | null; width: number; height: number; side: boolean }) {
  const [failed, setFailed] = useState(false);
  if (!side && (!url || failed)) return null;
  return (
    <View style={{ width, height, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
      borderRadius: side ? undefined : 8, backgroundColor: side ? WEB_THEME.page : undefined }}>
      {url && !failed ? (
        <Image source={{ uri: url }} resizeMode="contain" onError={() => setFailed(true)}
          fadeDuration={0} style={{ width: '100%', height: '100%' }} />
      ) : <Megaphone size={24} color={WEB_THEME.primary} />}
    </View>
  );
}

function AdCard({ ad, page, placement, width, onDismiss }: {
  ad: AdCreative; page: AdPage; placement: AdPosition; width: number;
  onDismiss: () => void;
}) {
  const top = placement === 'top';
  const href = adClickUrl(page, placement, ad.id);
  const linkLabel = `Mở quảng cáo ${ad.title}`;
  const thumbnail = Math.min(width * 0.24, TOP_IMAGE_WIDTH[ad.size]);
  const content = (
    <View style={{ flexDirection: top ? 'row' : 'column', alignItems: top ? 'center' : 'stretch', paddingLeft: top ? 10 : 0 }}>
      <AdImage key={ad.image_url} url={ad.image_url} side={!top}
        width={top ? thumbnail : width - 2} height={top ? thumbnail : Math.round(width * 0.75)} />
      <View className="flex-row items-center gap-2 px-3 py-2.5" style={top ? { flex: 1 } : { height: 58 }}>
        <View className="flex-1 gap-0.5">
          <Text className="text-sm font-bold text-brand-primary" numberOfLines={1}>{ad.title}</Text>
          {ad.description && <Text className="text-xs text-brand-text" numberOfLines={top ? 2 : 1}>{ad.description}</Text>}
        </View>
        {ad.can_click && <ExternalLink size={15} color={WEB_THEME.primary} />}
      </View>
    </View>
  );
  return (
    <View testID={`ad-${placement}`} className="overflow-hidden rounded-2xl border border-brand-line"
      style={{ width: top ? '100%' : width, maxWidth: top ? TOP_WIDTH[ad.size] : undefined, alignSelf: top ? 'flex-start' : undefined, backgroundColor: WEB_THEME.card }}>
      <View className="flex-row items-center gap-1 pl-3 pr-1">
        <Text className="flex-1 text-[11px] font-medium text-brand-textSoft">Quảng cáo</Text>
        <Pressable onPress={onDismiss} className="h-9 w-9 items-center justify-center"
          accessibilityRole="button" accessibilityLabel={`Tắt quảng cáo ${ad.title}`}>
          <X size={16} color={WEB_THEME.primary} />
        </Pressable>
      </View>
      {!ad.can_click ? content : Platform.OS === 'web' ? (
        <a href={href} target="_blank" rel="noopener noreferrer" aria-label={linkLabel}
          style={{ display: 'block', textDecoration: 'none' }}>
          {content}
        </a>
      ) : (
        <Pressable accessibilityRole="link" accessibilityLabel={linkLabel}
          onPress={() => void Linking.openURL(href).catch(() => {})}>
          {content}
        </Pressable>
      )}
    </View>
  );
}

type Dismissals = Record<string, number>;

export default function PageAds({ page, userId, header, children, gap, style, onLayout }: {
  page: AdPage;
  userId?: string;
  header?: ReactNode;
  children: ReactNode;
  gap: number;
  style?: ViewProps['style'];
  onLayout?: ViewProps['onLayout'];
}) {
  const ads = usePageAds(page);
  const queryClient = useQueryClient();
  const [, updateClock] = useReducer(value => value + 1, 0);
  const owner = userId ?? 'guest';
  const storageKey = `${STORAGE_PREFIX}:${owner}`;
  const dismissalsQueryKey = ['dismissed-ads', owner];
  const { data: hidden } = useQuery<Dismissals>({
    queryKey: dismissalsQueryKey, staleTime: Infinity,
    queryFn: async () => {
      try { return JSON.parse(await AsyncStorage.getItem(storageKey) ?? '{}') ?? {}; }
      catch { return {}; }
    },
  });
  const now = Date.now();
  const nextExpiry = Math.min(Infinity, ...Object.values(hidden ?? {}).filter(expiry => expiry > now));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(updateClock, Math.max(0, nextExpiry - Date.now()) + 25);
    return () => clearTimeout(timer);
  }, [nextExpiry]);

  const dismissalKey = (ad: AdCreative, position: AdPosition) => `${page}:${position}:${ad.id}`;
  function dismiss(ad: AdCreative, position: AdPosition) {
    const recent = Object.entries(queryClient.getQueryData<Dismissals>(dismissalsQueryKey) ?? {})
      .filter(([, expiry]) => expiry > Date.now());
    const next = {
      ...Object.fromEntries(recent), [dismissalKey(ad, position)]: Date.now() + ad.redisplay_minutes * 60_000,
    };
    queryClient.setQueryData(dismissalsQueryKey, next);
    void AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
  }

  const { width } = useWindowDimensions();
  const zoom = Platform.OS === 'web' && typeof document !== 'undefined' ? Number(document.documentElement.style.zoom) || 1 : 1;
  const layoutWidth = width / zoom;
  const wide = Platform.OS === 'web' && layoutWidth >= 1100;
  function available(position: AdPosition) {
    const first = ads?.placements?.[position];
    if (!first || !hidden) return [];
    const cards = [first, ...(ads.alternatives?.[position] ?? [])];
    return cards.filter(ad => (hidden[dismissalKey(ad, position)] ?? 0) <= now);
  }
  const leftAds = wide ? available('left') : [];
  const rightAds = wide ? available('right') : [];
  let [left] = leftAds;
  let [right] = rightAds;
  if (left && right && left.id === right.id) {
    if (right.mode === 'random') right = rightAds.find(ad => ad.id !== left.id) ?? right;
    if (right.id === left.id && left.mode === 'random') left = leftAds.find(ad => ad.id !== right.id) ?? left;
  }
  const preferSides = wide && ads?.placements?.left && ads.placements.right;
  const top = page === 'trips' && !preferSides ? available('top')[0] : undefined;
  const maxRail = Math.floor((layoutWidth - 720 - 88) / 2);
  const railWidth = Math.min(SIDE_WIDTH[ads?.sideSize ?? 'medium'], maxRail);
  const leftWidth = left ? railWidth : 0;
  const rightWidth = right ? railWidth : 0;
  const feed = page === 'feed';
  const laneWidth = Math.max(leftWidth, rightWidth);
  const leftLane = feed ? laneWidth : leftWidth;
  const rightLane = feed ? laneWidth : rightWidth;
  const feedWidth = 960 + (laneWidth ? (laneWidth + 16) * 2 : 0);
  const sticky = { position: 'sticky', top: 16 } as unknown as ViewStyle;

  return (
    <View onLayout={onLayout} style={[{
      flexDirection: 'row', alignItems: 'flex-start', gap: 16,
      width: '100%', alignSelf: 'center', maxWidth: feed ? feedWidth : undefined,
    }, style]}>
      {leftLane > 0 && (
        <View style={[sticky, { width: leftLane, alignItems: 'flex-end', gap: 12 }]}>
          {left && <AdCard key={left.id} ad={left} page={page} placement="left" width={leftWidth} onDismiss={() => dismiss(left, 'left')} />}
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0, maxWidth: feed ? 920 : undefined, gap }}>
        {header}
        {top && <AdCard ad={top} page={page} placement="top" width={layoutWidth} onDismiss={() => dismiss(top, 'top')} />}
        {children}
      </View>
      {rightLane > 0 && (
        <View style={[sticky, { width: rightLane, alignItems: 'flex-start', gap: 12 }]}>
          {right && <AdCard key={right.id} ad={right} page={page} placement="right" width={rightWidth} onDismiss={() => dismiss(right, 'right')} />}
        </View>
      )}
    </View>
  );
}
