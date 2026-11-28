import { Platform } from 'react-native';

export const WEB_DISPLAY_SIZES = [95, 100, 110] as const;
export type WebDisplaySize = (typeof WEB_DISPLAY_SIZES)[number];
export const DEFAULT_WEB_COLOR = '#0f4c5c';

type RGB = [number, number, number];
const THEME_COLORS = ['primary', 'primary-strong', 'accent', 'accent-strong', 'background-dark', 'page', 'card', 'background', 'background-alt', 'accent-light'] as const;
const validColor = (value: string | null): value is string => Boolean(value && /^#[0-9a-f]{6}$/i.test(value));
// React Native Web accepts var() colors directly. Tailwind also uses the channel values for opacity modifiers.
export const webThemeColor = (name: (typeof THEME_COLORS)[number], fallback: string) =>
  Platform.OS === 'web' ? `var(--vivu-color-${name}, ${fallback})` : fallback;

export const WEB_THEME = {
  primary: webThemeColor('primary', '#0f4c5c'),
  primaryStrong: webThemeColor('primary-strong', '#09343f'),
  accent: webThemeColor('accent', '#0c77b0'),
  accentStrong: webThemeColor('accent-strong', '#095e8c'),
  page: webThemeColor('page', '#F8F9FA'),
  card: webThemeColor('card', '#FFFFFF'),
  background: webThemeColor('background', '#FBF5EA'),
};

const storageKey = (userId: string) => `vivu-web-display-size:${userId}`;

export function readWebDisplaySize(userId?: string): WebDisplaySize {
  if (!userId || typeof window === 'undefined') return 100;
  try {
    const stored = Number(window.localStorage.getItem(storageKey(userId)));
    return WEB_DISPLAY_SIZES.find(size => size === stored) ?? 100;
  } catch {
    return 100;
  }
}

export function applyWebDisplaySize(size: WebDisplaySize) {
  if (typeof document === 'undefined') return;
  if (size === 100) document.documentElement.style.removeProperty('zoom');
  else document.documentElement.style.setProperty('zoom', String(size / 100));
}

export function saveWebDisplaySize(userId: string, size: WebDisplaySize) {
  applyWebDisplaySize(size);
  try { window.localStorage.setItem(storageKey(userId), String(size)); }
  catch { /* Still apply the size for the current session. */ }
}

export function readWebColor(userId?: string): string {
  if (!userId || typeof window === 'undefined') return DEFAULT_WEB_COLOR;
  try {
    const stored = window.localStorage.getItem(`vivu-web-color:${userId}`);
    return validColor(stored) ? stored : DEFAULT_WEB_COLOR;
  } catch {
    return DEFAULT_WEB_COLOR;
  }
}

export function applyWebColor(value: string) {
  if (typeof document === 'undefined') return;
  const style = document.documentElement.style;
  if (!validColor(value) || value === DEFAULT_WEB_COLOR) {
    THEME_COLORS.forEach(color => {
      style.removeProperty(`--vivu-${color}`);
      style.removeProperty(`--vivu-color-${color}`);
    });
    return;
  }

  const rgb = [1, 3, 5].map(offset => parseInt(value.slice(offset, offset + 2), 16)) as RGB;
  const luminance = (color: RGB) => color.reduce((sum, channel, index) => {
    const srgb = channel / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] * (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
  }, 0);
  const dim = (color: RGB, factor: number) => color.map(channel => Math.round(channel * factor)) as RGB;
  let accent = rgb;
  while (luminance(accent) > 0.175) accent = dim(accent, 0.9);
  const tint = (amount: number) => rgb.map(channel => Math.round(255 - (255 - channel) * amount));
  const palette = [dim(accent, 0.82), dim(accent, 0.66), accent, dim(accent, 0.9), dim(accent, 0.82),
    tint(0.10), tint(0.03), tint(0.12), tint(0.16), tint(0.42)];
  THEME_COLORS.forEach((color, index) => {
    const channels = palette[index].join(' ');
    style.setProperty(`--vivu-${color}`, channels);
    style.setProperty(`--vivu-color-${color}`, `rgb(${channels})`);
  });
}

export function saveWebColor(userId: string, value: string) {
  if (!validColor(value)) return;
  applyWebColor(value);
  try { window.localStorage.setItem(`vivu-web-color:${userId}`, value); }
  catch { /* Still apply the color for the current session. */ }
}
