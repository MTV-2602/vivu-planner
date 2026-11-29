export const AD_PAGES = ['trips', 'feed'] as const;
export const AD_POSITIONS = ['top', 'left', 'right'] as const;
const TARGETS = ['trips_top', 'trips_left', 'trips_right', 'feed_left', 'feed_right'] as const;
export const AD_SIZES = ['small', 'medium', 'large'] as const;
const AD_MODES = ['random', 'fixed'] as const;

export type AdPage = typeof AD_PAGES[number];
type AdPosition = typeof AD_POSITIONS[number];
type AdTarget = typeof TARGETS[number];
type AdSize = typeof AD_SIZES[number];

type AdCreative = {
  title: string;
  description: string | null;
  image_url: string | null;
  target_url: string | null;
};

type AdInput = AdCreative & {
  targets: Partial<Record<AdTarget, AdSize>>;
  mode: typeof AD_MODES[number];
  enabled: boolean;
  redisplay_minutes: number;
  starts_at: string | null;
  ends_at: string | null;
};

export type Ad = AdInput & { id: string; created_at: string };

export function isAdPage(value: unknown): value is AdPage {
  return AD_PAGES.some(page => page === value);
}

export function isAdTarget(value: string): value is AdTarget {
  return TARGETS.some(target => target === value);
}

export function parseAdImage(value: unknown) {
  const maxBytes = 3 * 1024 * 1024;
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4 + 64) return null;
  const encoded = /^data:image\/[\w+-]+;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1];
  if (!encoded || encoded.length % 4 !== 0) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > maxBytes) return null;
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { bytes, ext: 'png', contentType: 'image/png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { bytes, ext: 'jpg', contentType: 'image/jpeg' };
  }
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return { bytes, ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

function httpsUrl(value: unknown): string | null | undefined {
  if (typeof value !== 'string') return value === null ? null : undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 2048) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048) {
      return url.href;
    }
  } catch {}
  return undefined;
}

// The admin inputs Vietnam civil time (UTC+7), regardless of the device time zone.
function parseAdTime(value: unknown): string | null | undefined {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const local = value.trim().replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) || local < '2000' || local > '9999-12-31T23:59') {
    return undefined;
  }
  const calendar = new Date(`${local}:00Z`);
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 16) !== local) return undefined;
  return new Date(`${local}:00+07:00`).toISOString();
}

export function validateAd(input: unknown): { value: AdInput } | { error: string } {
  if (!input || typeof input !== 'object') return { error: 'Dữ liệu quảng cáo không hợp lệ.' };
  const row = input as Record<string, unknown>;
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  if (!title || title.length > 120) return { error: 'Nhập tiêu đề từ 1 đến 120 ký tự.' };
  const description = typeof row.description === 'string' ? row.description.trim() : row.description;
  if (description !== null && (typeof description !== 'string' || description.length > 300)) {
    return { error: 'Mô tả được tối đa 300 ký tự.' };
  }
  const targets: AdInput['targets'] = {};
  if (!row.targets || typeof row.targets !== 'object') return { error: 'Hãy chọn ít nhất một vị trí hiển thị.' };
  for (const [target, size] of Object.entries(row.targets)) {
    const validSize = AD_SIZES.find(option => option === size);
    if (!isAdTarget(target) || !validSize) return { error: 'Vị trí hoặc kích thước không hợp lệ.' };
    targets[target] = target === 'trips_top' ? validSize : 'medium';
  }
  if (!Object.keys(targets).length) return { error: 'Hãy chọn ít nhất một vị trí hiển thị.' };
  const mode = AD_MODES.find(option => option === row.mode);
  if (!mode || typeof row.enabled !== 'boolean') {
    return { error: 'Chế độ hoặc trạng thái hiển thị không hợp lệ.' };
  }
  const minutes = row.redisplay_minutes;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    return { error: 'Thời gian hiện lại phải từ 1 đến 1440 phút.' };
  }
  const image_url = httpsUrl(row.image_url);
  const target_url = httpsUrl(row.target_url);
  if (image_url === undefined || target_url === undefined) {
    return { error: 'Liên kết ảnh và liên kết đích phải là URL HTTPS hợp lệ.' };
  }
  const starts_at = parseAdTime(row.starts_at);
  const ends_at = parseAdTime(row.ends_at);
  if (starts_at === undefined || ends_at === undefined) {
    return { error: 'Nhập ngày giờ hợp lệ theo giờ Việt Nam.' };
  }
  if (starts_at && ends_at && ends_at <= starts_at) {
    return { error: 'Thời gian kết thúc phải sau thời gian bắt đầu.' };
  }
  return { value: {
    title, description: description || null, targets, mode,
    enabled: row.enabled, redisplay_minutes: minutes, image_url, target_url, starts_at, ends_at,
  } };
}

export function selectAds(ads: Ad[], page: AdPage, now: number, random = Math.random) {
  const active: Record<AdPosition, { ad: Ad; size: AdSize }[]> = { top: [], left: [], right: [] };
  let nextChange = Infinity;
  for (const ad of ads) {
    if (!ad.enabled) continue;
    const positions = AD_POSITIONS.flatMap(position => {
      const target = `${page}_${position}`;
      const size = isAdTarget(target) && ad.targets[target];
      return size ? [{ position, size }] : [];
    });
    if (!positions.length) continue;
    const end = ad.ends_at ? Date.parse(ad.ends_at) : Infinity;
    if (end <= now) continue;
    const start = ad.starts_at ? Date.parse(ad.starts_at) : -Infinity;
    if (start > now) {
      nextChange = Math.min(nextChange, start);
      continue;
    }
    nextChange = Math.min(nextChange, end);
    for (const { position, size } of positions) active[position].push({ ad, size });
  }

  type PublicAd = Omit<AdCreative, 'target_url'> & {
    id: string; size: AdSize; mode: Ad['mode']; can_click: boolean; redisplay_minutes: number;
  };
  const placements: Partial<Record<AdPosition, PublicAd>> = {};
  const alternatives: Partial<Record<AdPosition, PublicAd[]>> = {};
  for (const placement of AD_POSITIONS) {
    const candidates = active[placement];
    if (!candidates.length) continue;
    const fixed = candidates.filter(({ ad }) => ad.mode === 'fixed').sort(({ ad: a }, { ad: b }) =>
      (b.starts_at ? Date.parse(b.starts_at) : 0) - (a.starts_at ? Date.parse(a.starts_at) : 0)
      || Date.parse(b.created_at) - Date.parse(a.created_at)
      || a.id.localeCompare(b.id)
    );
    const pool = candidates.filter(({ ad }) => ad.mode === 'random');
    const index = Math.floor(random() * pool.length);
    const ranked = [...fixed, ...pool.slice(index), ...pool.slice(0, index)];
    const [chosen, ...otherAds] = ranked.map(({ ad, size }) => ({
      id: ad.id, title: ad.title, description: ad.description, image_url: ad.image_url,
      size, mode: ad.mode, can_click: Boolean(ad.target_url), redisplay_minutes: ad.redisplay_minutes,
    }));
    placements[placement] = chosen;
    if (otherAds.length) alternatives[placement] = otherAds;
  }
  return { placements, alternatives, refreshAfterMs: Math.max(1000, Math.min(60_000, nextChange - now)) };
}
