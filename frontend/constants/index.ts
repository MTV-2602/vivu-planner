export const VIETNAMESE_CITIES = [
  'Hà Nội',
  'Đà Nẵng',
  'TP. Hồ Chí Minh',
  'Hội An',
  'Huế',
  'Nha Trang',
  'Đà Lạt',
  'Phú Quốc',
  'Sa Pa',
  'Ninh Bình',
  'Vũng Tàu',
];

export const PREFERENCE_OPTIONS = [
  { id: 'history', label: '🏛️ Lịch sử & Văn hóa' },
  { id: 'nature', label: '🌿 Thiên nhiên & Sinh thái' },
  { id: 'food', label: '🍜 Ẩm thực & Đặc sản' },
  { id: 'relax', label: '🛋️ Nghỉ dưỡng & Chill' },
  { id: 'adventure', label: '🧗 Khám phá mạo hiểm' },
  { id: 'shopping', label: '🛍️ Mua sắm & Giải trí' },
  { id: 'coffee', label: '☕ Cà phê view đẹp' },
  { id: 'healing', label: '🌱 Du lịch chữa lành' },
  { id: 'photo', label: '📸 Check-in sống ảo' },
  { id: 'spiritual', label: '🪷 Du lịch tâm linh' },
  { id: 'camping', label: '⛺ Cắm trại & Dã ngoại' },
  { id: 'biking', label: '🛵 Phượt xe máy' },
  { id: 'art', label: '🎨 Nghệ thuật & Bảo tàng' },
  { id: 'nightlife', label: '🍸 Cuộc sống về đêm' },
  { id: 'watersports', label: '🏄 Thể thao dưới nước' },
  { id: 'farm', label: '🍓 Nông trại & Trái cây' },
  { id: 'wellness', label: '💆 Spa & Sức khỏe' },
  { id: 'local_life', label: '🏡 Trải nghiệm bản địa' },
];

export const BRAND_COLORS = {
  bg: '#FBF5EA',
  bgAlt: '#F3ECDC',
  bgDark: '#0f4c5c',
  text: '#1B2420',
  textSoft: '#3F4F45',
  textMuted: '#6E7B70',
  textDark: '#F3ECDC',
  primary: '#0f4c5c',
  primaryStrong: '#09343f',
  accent: '#0c77b0',
  accentStrong: '#095e8c',
  gold: '#F0B255',
  danger: '#B23B3B',
  line: 'rgba(27,36,32,0.12)',
};

// ─── ENUMS CHUẨN HÓA ────────────────────────────────────────────────────────
export enum UserRole {
  USER = 'user',
  ADMIN = 'admin',
}

export enum TripStatus {
  DRAFT = 'draft',
  ACTIVE = 'active',
  COMPLETED = 'completed',
  ARCHIVED = 'archived',
}

export enum TravelerType {
  SOLO = 'solo',
  COUPLE = 'couple',
  FAMILY = 'family',
  FRIENDS = 'friends',
  OTHER = 'other',
}

export const TRAVELER_TYPES = [
  { value: TravelerType.SOLO, label: 'Đi một mình' },
  { value: TravelerType.COUPLE, label: 'Cặp đôi' },
  { value: TravelerType.FAMILY, label: 'Gia đình' },
  { value: TravelerType.FRIENDS, label: 'Nhóm bạn' },
  { value: TravelerType.OTHER, label: 'Khác' },
];

export enum ItineraryItemType {
  ACCOMMODATION = 'accommodation',
  TRANSPORT = 'transport',
  DINING = 'dining',
  ATTRACTION = 'attraction',
  RENTAL = 'rental',
  EXPERIENCE = 'experience',
}

export enum PaymentStatus {
  PENDING = 'pending',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
  REFUNDED = 'refunded',
}

export enum PaymentMethod {
  PAYOS = 'payos',
  MOMO = 'momo',
  ADMIN = 'admin',
}

// ─── ĐỊNH MỨC DỰ TOÁN NGÂN SÁCH (ĐỒNG BỘ 100% VỚI BACKEND) ─────────────────
export const BUDGET_ESTIMATION_CONFIG = {
  ROOM_COST_PER_NIGHT_PER_ROOM: 200_000,
  DAILY_EXPENSE_PER_GUEST: 120_000,

  /**
   * Tính toán ngân sách tối thiểu cho chuyến đi dựa trên số ngày, số đêm và số lượng khách.
   * Quy ước: 1 phòng đôi cho 2 khách (200k/đêm/phòng), chi phí ăn uống & di chuyển cơ bản 120k/khách/ngày.
   */
  calculateMinimumBudget: (daysCount: number, nightsCount: number, travelerCount: number): number => {
    const travelers = Math.max(1, travelerCount || 1);
    const days = Math.max(1, daysCount || 1);
    const nights = Math.max(0, nightsCount || 0);

    const roomCount = Math.ceil(travelers / 2);
    const estimatedRoomCost = roomCount * nights * BUDGET_ESTIMATION_CONFIG.ROOM_COST_PER_NIGHT_PER_ROOM;
    const estimatedDailyCost = travelers * days * BUDGET_ESTIMATION_CONFIG.DAILY_EXPENSE_PER_GUEST;

    return estimatedRoomCost + estimatedDailyCost;
  },

  calculateDetailedBudget: (daysCount: number, nightsCount: number, travelerCount: number): { minBudget: number; daysCount: number; nightsCount: number } => {
    const days = Math.max(1, daysCount || 1);
    const nights = Math.max(0, nightsCount || 0);
    const minBudget = BUDGET_ESTIMATION_CONFIG.calculateMinimumBudget(days, nights, travelerCount);
    return { minBudget, daysCount: days, nightsCount: nights };
  },
};

// ─── ĐƯỜNG DẪN ỨNG DỤNG (APP ROUTES) ─────────────────────────────────────────
export const APP_ROUTES = {
  HOME: '/',
  LANDING: '/landing',
  SIGN_IN: '/dang-nhap',
  SIGN_UP: '/dang-ky',
  TRIPS: '/chuyen-di',
  NEW_TRIP: '/chuyen-di/moi',
  TRIP_DETAIL: (id: string) => `/chuyen-di/${id}`,
  FEED: '/bang-tin',
  ADMIN: '/admin',
  ADMIN_USERS: '/admin/users',
  ADMIN_TRIPS: '/admin/trips',
  ADMIN_KEYS: '/admin/keys',
  ADMIN_REVENUE: '/admin/revenue',
  ADMIN_PARTNERS: '/admin/partners',
  ADMIN_PACKAGES: '/admin/packages',
  ADMIN_POSTS: '/admin/posts',
  ADMIN_ADS: '/admin/ads',
  ADMIN_NOTIFICATIONS: '/admin/notifications',
};

// ─── TÊN MIỀN PRODUCTION (SITE URL) ──────────────────────────────────────────
// Domain chính thức của ứng dụng, có thể ghi đè qua biến môi trường EXPO_PUBLIC_SITE_URL
export const SITE_URL: string = (process.env.EXPO_PUBLIC_SITE_URL || 'https://vivuai.vercel.app').replace(/\/+$/, '');

/**
 * Lấy origin hiện tại: Web dùng window.location.origin, Native dùng SITE_URL.
 */
export function getSiteOrigin(): string {
  if (typeof window !== 'undefined' && typeof document !== 'undefined' && window.location?.origin && /^https?:/.test(window.location.origin)) {
    return window.location.origin;
  }
  return SITE_URL;
}

// ─── 63 TỈNH THÀNH VIỆT NAM (TAG BẮT BUỘC BÀI ĐĂNG) ─────────────────────────
export const VIETNAM_PROVINCES = [
  'Hà Nội', 'TP. Hồ Chí Minh', 'Đà Nẵng', 'Hải Phòng', 'Cần Thơ',
  'An Giang', 'Bà Rịa - Vũng Tàu', 'Bắc Giang', 'Bắc Kạn', 'Bạc Liêu',
  'Bắc Ninh', 'Bến Tre', 'Bình Định', 'Bình Dương', 'Bình Phước',
  'Bình Thuận', 'Cà Mau', 'Cao Bằng', 'Đắk Lắk', 'Đắk Nông',
  'Điện Biên', 'Đồng Nai', 'Đồng Tháp', 'Gia Lai', 'Hà Giang',
  'Hà Nam', 'Hà Tĩnh', 'Hải Dương', 'Hậu Giang', 'Hòa Bình',
  'Hưng Yên', 'Khánh Hòa', 'Kiên Giang', 'Kon Tum', 'Lai Châu',
  'Lâm Đồng', 'Lạng Sơn', 'Lào Cai', 'Long An', 'Nam Định',
  'Nghệ An', 'Ninh Bình', 'Ninh Thuận', 'Phú Thọ', 'Phú Yên',
  'Quảng Bình', 'Quảng Nam', 'Quảng Ngãi', 'Quảng Ninh', 'Quảng Trị',
  'Sóc Trăng', 'Sơn La', 'Tây Ninh', 'Thái Bình', 'Thái Nguyên',
  'Thanh Hóa', 'Thừa Thiên Huế', 'Tiền Giang', 'Trà Vinh', 'Tuyên Quang',
  'Vĩnh Long', 'Vĩnh Phúc', 'Yên Bái'
];

// ─── DANH MỤC PHÂN LOẠI (TAG BẮT BUỘC BÀI ĐĂNG) ──────────────────────────────
export const POST_CATEGORIES = [
  { id: 'stay', label: 'Lưu trú', icon: '🏨', color: '#3B82F6', bg: '#EFF6FF' },
  { id: 'food_normal', label: 'Ăn uống thông thường', icon: '🍜', color: '#F97316', bg: '#FFF7ED' },
  { id: 'food_local', label: 'Ăn uống địa phương', icon: '🍲', color: '#EA580C', bg: '#FFEDD5' },
  { id: 'cafe', label: 'Cà phê', icon: '☕', color: '#92400E', bg: '#FEF3C7' },
  { id: 'entertainment', label: 'Vui chơi giải trí', icon: '🎡', color: '#8B5CF6', bg: '#F5F3FF' },
  { id: 'other', label: 'Khác', icon: '🏷️', color: '#6B7280', bg: '#F3F4F6' },
];

export const POST_ASPECT_OPTIONS = {
  quality: ['Xuất sắc', 'Rất tốt', 'Tốt', 'Bình thường', 'Kém'],
  service: ['Chu đáo', 'Nhiệt tình', 'Nhanh nhẹn', 'Bình thường', 'Chậm chạp'],
  atmosphere: ['Yên tĩnh', 'Sôi động', 'Lãng mạn', 'Ấm cúng', 'Rộng rãi thoáng mát', 'Sang trọng'],
  waiting_time: ['Không phải chờ', '< 10 phút', '10 - 30 phút', '> 30 phút'],
  booking_method: ['Không cần đặt trước', 'Đặt qua hotline', 'Đặt qua ứng dụng', 'Bắt buộc đặt trước'],
  parking: ['Bãi đỗ xe máy miễn phí', 'Bãi đỗ ô tô rộng', 'Có thu phí gửi xe', 'Khó tìm chỗ đỗ'],
};

// ─── GIAO DIỆN & RESPONSIVE ──────────────────────────────────────────────────
export const UI_BREAKPOINTS = {
  DESKTOP: 900,
};

export const QUERY_CACHE_TIMES = {
  TRIPS_LIST_MS: 30_000,
  TRIP_DETAIL_MS: 10_000,
};

/**
 * Kiểm tra người dùng có đang sở hữu gói Premium còn hiệu lực hay không.
 * Nếu có premium_until thì thời hạn phải lớn hơn thời điểm hiện tại.
 */
export function isUserPremium(profile?: { is_premium?: boolean; premium_until?: string | null } | null): boolean {
  if (!profile) return false;
  if (profile.is_premium) return true;
  if (profile.premium_until) return new Date(profile.premium_until) > new Date();
  return false;
}

export const BLACKLIST_KEYWORD_PATTERNS = [
  /(?:^|[^\p{L}\p{N}])(đụ|địt|đm|đkm|vcl|đcl|clgt|lồn|buồi|cặc|chó đẻ|óc chó|mẹ mày|bà mẹ mày|đồ ngu)(?=[^\p{L}\p{N}]|$)/iu,
  /(?:^|[^\p{L}\p{N}])(cá độ|đánh bạc|lô đề|tài xỉu|casino|kubet|thabet|nổ hũ|bắn cá đổi thưởng|cho vay nặng lãi|bốc bát họ|tiền ảo lừa đảo)(?=[^\p{L}\p{N}]|$)/iu,
  /(?:liên hệ|zalo|hotline|sđt|call|inbox)\s*(?:ngay|qua|số)?\s*:?\s*(?:0|\+84)[3|5|7|8|9]\d{8}\b/iu,
  /(?:t\.me\/|bit\.ly\/|cacuoc|gamebai|kiemtiennhanh|nhacai)/i,
];

