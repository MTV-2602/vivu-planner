import { WEB_THEME } from '../../../lib/webAppearance';
import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  View, Text, ScrollView, Pressable, TextInput, Image,
  Animated, Platform, KeyboardAvoidingView, ActivityIndicator, Modal, useWindowDimensions, Linking,
  StatusBar,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import {
  Compass, Sparkles, ArrowLeft, ArrowRight,
  MapPin, AlertTriangle, Crown,
  Trash2, Edit3, Check, Calendar, Plus, ShoppingBag, X, GripVertical, Clock,
  Users, Share2, Copy, Link as LinkIcon,
} from 'lucide-react-native';
import { api } from '../../../lib/api';
import { useRealtimeChannel, draftCartTopic, tripTopic } from '../../../lib/realtime';
import { clearCache } from '../../../lib/cache';
import { useAuth } from '../../../hooks/useAuth';
import { usePaymentStatus } from '../../../hooks/usePaymentStatus';
import { formatWallet } from '../../../lib/plans';
import PremiumModal from '../../../components/PremiumModal';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Reveal from '../../../components/Reveal';
import { useReducedMotion } from '../../../components/loading/Skeleton';
import BudgetBreakdown, { BudgetBreakdownData, getBudgetTotal } from '../../../components/cart/BudgetBreakdown';
import TripDateRange from '../../../components/cart/TripDateRange';
import LiveBudgetBar from '../../../components/cart/LiveBudgetBar';
import CuratedMap, { getCityCenterCoords } from '../../../components/map/CuratedMap';
import GoogleMapsRoutePlanner, { RouteWaypoint } from '../../../components/map/GoogleMapsRoutePlanner';
import { getCalendarTimeRange } from '../../../lib/calendarTime';
import { PlaceItem, isProLocalPlace, formatPlaceCost, formatPlacePrice, withoutLegacyGeneratedPrice } from '../../../components/map/PlacePopup';
import { getCuratedPlacesForCity } from '../../../constants/curatedPlaces';
import {
  VIETNAMESE_CITIES, TRAVELER_TYPES, PREFERENCE_OPTIONS, BRAND_COLORS,
  BUDGET_ESTIMATION_CONFIG, APP_ROUTES, TravelerType, getSiteOrigin,
} from '../../../constants';

const LOADING_STAGES = [
  'Đang tra cứu dự báo thời tiết tại điểm đến...',
  'Đang quét địa điểm lưu trú & ăn uống thực tế (OpenStreetMap)...',
  'Đang cá nhân hóa lịch trình tối ưu bằng Gemini AI...',
  'Đang cấu hình các phương án dự phòng sự cố...',
  'Đang khởi tạo cơ sở dữ liệu chuyến đi của bạn...',
];

const CATEGORY_NAMES_VI: Record<string, string> = {
  dining: 'Ăn uống',
  cafe: 'Cà phê',
  hotel: 'Khách sạn',
  accommodation: 'Khách sạn',
  attraction: 'Tham quan',
  experience: 'Trải nghiệm',
  rental: 'Thuê xe',
  transport: 'Di chuyển',
  default: 'Địa điểm',
};

const normalizePlaceKey = (str?: string) =>
  (str || '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');

const parseErrorMessage = (error: any, fallback = 'Có lỗi xảy ra khi tạo chuyến đi'): string => {
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  if (typeof error.response?.data?.error === 'string') return error.response.data.error;
  if (typeof error.response?.data?.message === 'string') return error.response.data.message;
  if (typeof error.response?.data?.error?.message === 'string') return error.response.data.error.message;
  if (typeof error.response?.data?.details === 'string') return error.response.data.details;
  if (typeof error.message === 'string') return error.message;
  if (typeof error.error === 'string') return error.error;
  if (error.code && error.message && typeof error.message === 'string') {
    return `${error.message} (${error.code})`;
  }
  if (error.response?.data?.code && error.response?.data?.message && typeof error.response.data.message === 'string') {
    return `${error.response.data.message} (${error.response.data.code})`;
  }
  try {
    const stringified = JSON.stringify(error);
    return stringified !== '{}' ? stringified : fallback;
  } catch {
    return fallback;
  }
};

const getBaseUrl = () => getSiteOrigin();

function getTodayString() {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const clean = dateStr.trim();
  
  // Try YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    const d = new Date(`${clean}T00:00:00`);
    if (!isNaN(d.getTime())) return d;
  }
  
  // Try DD/MM/YYYY or DD-MM-YYYY
  const match = clean.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (match) {
    const day = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1; // 0-indexed
    const year = parseInt(match[3], 10);
    const d = new Date(year, month, day);
    if (!isNaN(d.getTime())) return d;
  }
  
  // Fallback
  const d = new Date(clean);
  if (!isNaN(d.getTime())) return d;
  
  return null;
}

function formatToISODate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatDateForDisplay(dateStr: string): string {
  const parsed = parseDate(dateStr);
  if (!parsed) return dateStr;
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const year = parsed.getFullYear();
  return `${day}/${month}/${year}`;
}

function calculateMinimumBudget(startDateStr: string, endDateStr: string, travelerCount: number): { minBudget: number, daysCount: number, nightsCount: number } {
  const start = parseDate(startDateStr);
  const end = parseDate(endDateStr);
  let daysCount = 1;
  if (start && end) {
    const diffTime = Math.abs(end.getTime() - start.getTime());
    daysCount = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
  }
  const nightsCount = Math.max(0, daysCount - 1);
  return BUDGET_ESTIMATION_CONFIG.calculateDetailedBudget(daysCount, nightsCount, travelerCount);
}

function LoadingScreen({ stage }: { stage: number }) {
  const reducedMotion = useReducedMotion();
  const progressAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.timing(progressAnim, {
      toValue: (stage + 1) / LOADING_STAGES.length,
      duration: reducedMotion ? 0 : 500,
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progressAnim, reducedMotion, stage]);
  const progressWidth = progressAnim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });

  return (
    <View className="flex-1 bg-brand-bgDark items-center justify-center px-6">
      <View className="w-full max-w-sm items-center gap-8">
        <View className="w-24 h-24 items-center justify-center">
          <ActivityIndicator testID="trip-loading-spinner" accessibilityLabel="Đang tạo chuyến đi"
            animating={!reducedMotion} hidesWhenStopped={false} size={88} color="#8BE1FF" style={{ position: 'absolute' }} />
          <Compass size={42} color={BRAND_COLORS.textDark} />
        </View>

        <View className="items-center gap-2">
          <Text className="font-display font-extrabold text-2xl text-brand-textDark tracking-tight">
            ViVu Lập Lịch Thông Minh
          </Text>
          <Text className="font-serif text-sm italic text-center" style={{ color: '#B5D3DC' }}>
            "Lập trình trải nghiệm du lịch thông minh"
          </Text>
        </View>

        {/* Progress bar */}
        <View className="w-full bg-white/15 rounded-full h-2 overflow-hidden">
          <Animated.View
            style={{
              height: '100%', backgroundColor: '#8BE1FF',
              width: progressWidth, borderRadius: 999,
            }}
          />
        </View>

        <Text accessibilityLiveRegion="polite" className="text-sm font-semibold text-brand-textDark text-center">
          {LOADING_STAGES[stage]}
        </Text>


      </View>
    </View>
  );
}

export default function TripWizard() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    city?: string;
    days?: string;
    budget?: string;
    theme?: string;
    draft_id?: string;
    token?: string;
  }>();
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const mainScrollViewRef = useRef<ScrollView | null>(null);
  // Ref cho timer chuyển hướng trip_finalized để có thể cancel khi unmount
  const finalizeNavTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);



  // Form state
  const { user, isAdmin } = useAuth();
  const { paymentStatus, refetch: refetchStatus } = usePaymentStatus();

  useEffect(() => {
    if (isAdmin) {
      router.replace(APP_ROUTES.ADMIN as any);
    }
  }, [isAdmin]);

  // Dọn timer finalize khi component bị unmount
  useEffect(() => {
    return () => {
      if (finalizeNavTimerRef.current) clearTimeout(finalizeNavTimerRef.current);
    };
  }, []);

  const [showPremiumModal, setShowPremiumModal] = useState(false);
  const [title, setTitle] = useState('');
  const [destinationCity, setDestinationCity] = useState(VIETNAMESE_CITIES[0]);
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 2);
  const defaultEndDate = new Date(tomorrowDate);
  defaultEndDate.setDate(tomorrowDate.getDate() + 3);

  const [startDate, setStartDate] = useState(formatToISODate(tomorrowDate));
  const [endDate, setEndDate] = useState(formatToISODate(defaultEndDate));
  const [travelerCount, setTravelerCount] = useState(1);
  const [travelerType, setTravelerType] = useState('solo');
  const [manualBudgetTotal, setManualBudgetTotal] = useState<number | null>(null);
  const [budgetBreakdown, setBudgetBreakdown] = useState<BudgetBreakdownData>({
    transport: 0, accommodation: 0, dining: 0, cafe: 0, entertainment: 0,
  });
  const allocatedBudget = getBudgetTotal(budgetBreakdown);
  const budgetTotal = manualBudgetTotal ?? allocatedBudget;
  const [selectedPrefs, setSelectedPrefs] = useState<string[]>([]);
  const healthConditions = '';
  const specialRequirements = '';


  // ── STATE TẠO NHÓM CHỌN GIỎ HÀNG CHUNG & ĐỒNG BỘ REALTIME ──
  const [draftTripId, setDraftTripId] = useState<string | null>(params.draft_id || null);
  const [draftShareToken, setDraftShareToken] = useState<string | null>(params.token || null);
  const [draftOwnerId, setDraftOwnerId] = useState<string | null>(null);
  // Hàm gửi broadcast lên draft-cart:${draftTripId} (gán sau khi khởi tạo useRealtimeChannel bên dưới)
  const draftSendRef = useRef<(event: string, payload: any) => Promise<void>>(async () => {});
  const draftTripIdRef = useRef<string | null>(draftTripId);
  draftTripIdRef.current = draftTripId;
  // Theo dõi thao tác ghi giỏ hàng của chính mình đang chờ server + snapshot server mới nhất đã nhận
  const pendingWritesRef = useRef(0);
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastAppliedVersionRef = useRef(0);
  const latestServerSnapshotRef = useRef<any>(null);
  const cartTombstonesRef = useRef<Map<string, number>>(new Map());

  const getPlaceKeys = useCallback((placeOrItem: any): string[] => {
    const keys: string[] = [];
    const p = placeOrItem?.place || placeOrItem;
    if (p?.id) keys.push(String(p.id));
    if (placeOrItem?.id && placeOrItem.id !== p?.id) keys.push(String(placeOrItem.id));
    const name = p?.name || placeOrItem?.title || placeOrItem?.name;
    if (name && typeof name === 'string') {
      const norm = normalizePlaceKey(name);
      if (norm) keys.push(`name_${norm}`);
    }
    return keys;
  }, []);
  const [showGroupModal, setShowGroupModal] = useState<boolean>(false);
  const [isCreatingDraftGroup, setIsCreatingDraftGroup] = useState<boolean>(false);
  const [onlineMembers, setOnlineMembers] = useState<any[]>([]);
  const collaboratorCount = Math.max(1, onlineMembers.length);
  const onlineMemberNames = onlineMembers
    .map((m: any) => (m.user_id === user?.id ? 'Bạn' : (m.display_name || 'Thành viên')))
    .join(', ');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [isCreatingInvite, setIsCreatingInvite] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [groupToastMsg, setGroupToastMsg] = useState<string | null>(null);
  // 1 timer duy nhất cho toast nhóm — toast mới không bị timer của toast cũ tắt sớm
  const groupToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showGroupToast = (msg: string, ms = 3000) => {
    setGroupToastMsg(msg);
    if (groupToastTimerRef.current) clearTimeout(groupToastTimerRef.current);
    groupToastTimerRef.current = setTimeout(() => setGroupToastMsg(null), ms);
  };
  useEffect(() => () => {
    if (groupToastTimerRef.current) clearTimeout(groupToastTimerRef.current);
  }, []);

  // Phân quyền trưởng nhóm vs thành viên: Chỉ trưởng nhóm mới có quyền chốt danh sách & xếp lịch
  const isGroupDraftOwner = !draftTripId || !params.draft_id || draftOwnerId === user?.id;
  const isGroupMember = Boolean(draftTripId && params.draft_id && draftOwnerId && draftOwnerId !== user?.id);

  // Pro Workspace state
  const [useProWorkspace, setUseProWorkspace] = useState(false);
  const [hydratedDraftId, setHydratedDraftId] = useState<string | null>(null);
  const totalCredits = (paymentStatus?.pro_credits || 0) + (paymentStatus?.monthly_credits || 0);
  const remainingTrips = paymentStatus?.remainingTrips ?? totalCredits;
  const hasCredits = remainingTrips > 0 || Boolean(paymentStatus?.annualUntil);
  const canAccessWorkspace = Boolean(isAdmin || draftTripId || hasCredits);

  // Bảo vệ: Chỉ người dùng Pro hoặc thành viên nhóm giỏ hàng chung mới được phép mở và sử dụng Pro Workspace (Map Live)
  useEffect(() => {
    if (useProWorkspace && !canAccessWorkspace) {
      setUseProWorkspace(false);
    }
  }, [useProWorkspace, canAccessWorkspace]);
  const [pregenPlaces, setPregenPlaces] = useState<any[]>([]);
  const [loadingPregen, setLoadingPregen] = useState(false);
  const [placeSearchQuery, setPlaceSearchQuery] = useState('');
  const [placeCategoryFilter, setPlaceCategoryFilter] = useState<string>('all');
  const [activeScheduleDay, setActiveScheduleDay] = useState<number>(1);
  const [scheduleMapMode, setScheduleMapMode] = useState<'gmaps' | 'curated'>('gmaps');
  const [schedulingViewMode, setSchedulingViewMode] = useState<'calendar' | 'board' | 'timeline'>('calendar');
  const [draggedPlaceId, setDraggedPlaceId] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<number | 'unassigned' | null>(null);
  const [cartItems, setCartItems] = useState<{
    place: PlaceItem;
    pricing_option: 'auto' | 'manual';
    custom_cost: number | null;
    day_number: number;
    order_index: number;
    nights?: number;
    startHour?: number;
    startMinute?: number;
    durationMinutes?: number;
    added_by_name?: string;
    added_by_id?: string;
    updated_at?: number;
  }[]>([]);
  const cartItemsRef = useRef(cartItems);
  cartItemsRef.current = cartItems;
  const [editingCostPlaceId, setEditingCostPlaceId] = useState<string | null>(null);
  const [editCostInput, setEditCostInput] = useState('');
  const [hoveredPoolPlaceId, setHoveredPoolPlaceId] = useState<string | null>(null);
  const [isCartSheetOpen, setIsCartSheetOpen] = useState(false);
  const cartTouchStartY = useRef<number>(0);
  const cartMapIframeRef = useRef<HTMLIFrameElement>(null);
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isLargeScreen = windowWidth >= 900;
  const isMobile = windowWidth < 768;
  const safeTop = isMobile
    ? Math.max(insets.top, Platform.OS === 'android' ? (StatusBar.currentHeight || 28) : 16) + 12
    : 48;
  const safeBottom = isMobile ? Math.max(insets.bottom, 32) + 32 : 48;
  const [collectingViewMode, setCollectingViewMode] = useState<'list' | 'map' | 'both'>('list');

  useEffect(() => {
    if (windowWidth >= 1024) {
      setCollectingViewMode('both');
    } else {
      setCollectingViewMode('list');
    }
  }, [windowWidth >= 1024]);

  // ── STATE TỰ NHẬP ĐỊA ĐIỂM THỦ CÔNG (KHÔNG PHỤ THUỘC HARDCODE) ──
  const [showCustomPlaceModal, setShowCustomPlaceModal] = useState<boolean>(false);
  const [customPlaceTitle, setCustomPlaceTitle] = useState('');
  const [customPlaceCategory, setCustomPlaceCategory] = useState<'dining' | 'cafe' | 'hotel' | 'attraction' | 'other'>('dining');
  const [customPlaceCost, setCustomPlaceCost] = useState('');
  const [customPlaceAddress, setCustomPlaceAddress] = useState('');
  const [customPlaceGmapsUrl, setCustomPlaceGmapsUrl] = useState('');
  const [isResolvingGmaps, setIsResolvingGmaps] = useState(false);
  const [customPlaceCoords, setCustomPlaceCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [gmapsResolveSuccess, setGmapsResolveSuccess] = useState(false);

  const handleResolveGmaps = async (urlToParse?: string) => {
    const target = (urlToParse || customPlaceGmapsUrl).trim();
    if (!target) return;
    setIsResolvingGmaps(true);
    setGmapsResolveSuccess(false);
    try {
      const res = await api.post('/places/parse-google-maps', { url: target });
      if (res.data?.success && res.data?.data) {
        const d = res.data.data;
        if (d.name) setCustomPlaceTitle(d.name);
        if (d.address) setCustomPlaceAddress(d.address);
        if (d.category) setCustomPlaceCategory(d.category);
        if (d.lat && d.lng) {
          setCustomPlaceCoords({ lat: d.lat, lng: d.lng });
          setGmapsResolveSuccess(true);
        }
      }
    } catch (err: any) {
      console.warn('Lỗi phân tích Google Maps link:', err?.message);
    } finally {
      setIsResolvingGmaps(false);
    }
  };

  const { daysCount, nightsCount } = useMemo(() => {
    return calculateMinimumBudget(startDate, endDate, travelerCount);
  }, [startDate, endDate, travelerCount]);

  const currentCartTotal = useMemo(() => {
    const hotelItems = cartItems.filter(it =>
      ['hotel', 'accommodation', 'homestay', 'resort'].includes(String(it.place.category || '').toLowerCase())
    );
    const isSingleHotel = hotelItems.length === 1;

    return cartItems.reduce((acc, item) => {
      const isHotel = ['hotel', 'accommodation', 'homestay', 'resort'].includes(String(item.place.category || '').toLowerCase());
      const nights = isHotel ? (item.nights || (isSingleHotel ? Math.max(1, nightsCount) : 1)) : 1;
      return acc + (Number(item.custom_cost) || 0) * nights;
    }, 0);
  }, [cartItems, nightsCount]);

  // Không hardcode dữ liệu từ curatedPlaces: Chỉ hiển thị dữ liệu thực tế do AI sinh hoặc người dùng thêm
  const deduplicatedPool = useMemo(() => {
    const rawPool = pregenPlaces;
    const result: any[] = [];
    const seenKeys: string[] = [];

    rawPool.forEach((p: any) => {
      const key = (p.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
      if (!key) return;

      let isDup = false;
      for (const sk of seenKeys) {
        if (key === sk || (key.length >= 8 && sk.length >= 8 && (key.includes(sk) || sk.includes(key)))) {
          isDup = true;
          break;
        }
      }
      if (!isDup) {
        seenKeys.push(key);
        result.push(p);
      }
    });

    return result;
  }, [pregenPlaces]);

  const filteredPoolPlaces = useMemo(() => {
    return deduplicatedPool.filter((p: any) => {
      const matchCat = placeCategoryFilter === 'all' || p.category === placeCategoryFilter;
      const q = placeSearchQuery.toLowerCase().trim();
      const matchQuery = !q || p.name.toLowerCase().includes(q) || (p.address && p.address.toLowerCase().includes(q));
      return matchCat && matchQuery;
    });
  }, [deduplicatedPool, placeCategoryFilter, placeSearchQuery]);

  const dayValidationWarnings = useMemo(() => {
    const warnings: Record<number, { hotelCount: number; hotels: string[]; isOverloaded: boolean; missingDining: boolean }> = {};

    for (let d = 1; d <= daysCount; d++) {
      const dayItems = cartItems.filter(it => it.day_number === d);
      const hotels = dayItems.filter(it => {
        const cat = String(it.place.category || '').toLowerCase();
        return cat === 'hotel' || cat === 'accommodation' || cat === 'homestay' || cat === 'resort';
      }).map(it => it.place.name);

      const hasDining = dayItems.some(it => {
        const cat = String(it.place.category || '').toLowerCase();
        return cat === 'dining' || cat === 'cafe' || cat === 'food' || cat === 'restaurant';
      });

      warnings[d] = {
        hotelCount: hotels.length,
        hotels,
        isOverloaded: dayItems.length > 5,
        missingDining: dayItems.length >= 2 && !hasDining
      };
    }

    return warnings;
  }, [cartItems, daysCount]);

  const scheduleRoutePlaces = useMemo(() => {
    const items = cartItems.filter(it => Number(it.day_number) === Number(activeScheduleDay));
    return items.sort((a, b) => a.order_index - b.order_index).map(it => it.place);
  }, [cartItems, activeScheduleDay]);

  // Đồng bộ chi tiết hành động thêm/bớt địa điểm: broadcast tức thì cho nhóm + ghi op lên server (nguồn chuẩn)
  const broadcastCartAction = (action: {
    type: 'cart_item_added' | 'cart_item_removed' | 'cart_cleared';
    item?: any;
    placeId?: string;
    placeName?: string;
    deletedKeys?: string[];
    deleted_at?: number;
  }) => {
    if (!draftTripIdRef.current) return;
    const senderName = user?.user_metadata?.display_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'Thành viên';
    const senderId = user?.id;
    const timestamp = Date.now();
    const send = draftSendRef.current;

    if (action.type === 'cart_item_added' && action.item) {
      send('cart_item_added', { item: action.item, senderId, senderName, timestamp });
      persistSharedCart({ op: { type: 'add', item: action.item } });
    } else if (action.type === 'cart_item_removed') {
      const keys = action.deletedKeys && action.deletedKeys.length > 0
        ? action.deletedKeys
        : (action.placeId ? [action.placeId] : []);
      send('cart_item_removed', {
        placeId: action.placeId,
        placeName: action.placeName,
        deletedKeys: keys,
        deleted_at: action.deleted_at || timestamp,
        senderId,
        senderName,
        timestamp,
      });
      if (keys.length > 0) persistSharedCart({ op: { type: 'remove', keys } });
    } else if (action.type === 'cart_cleared') {
      send('cart_cleared', { senderId, senderName, timestamp });
      persistSharedCart({ op: { type: 'clear' } });
    }
  };

  // Phát thông báo broadcast chuyển trang đồng bộ cho tất cả thành viên trong nhóm đang cùng chọn giỏ hàng
  const broadcastTripFinalized = async (targetTripId: string) => {
    if (!draftTripIdRef.current) return;
    await draftSendRef.current('trip_finalized', {
      tripId: targetTripId,
      redirectUrl: APP_ROUTES.TRIP_DETAIL(targetTripId),
    });
  };

  // ── ĐỒNG BỘ GIỎ HÀNG NHÓM: SERVER LÀ NGUỒN CHUẨN ──
  // Áp snapshot server (PUT response / GET / shared_cart_synced) khi version mới hơn và không còn thao tác ghi của mình đang chờ
  // opts.force: cho phép áp lại snapshot cùng version (GET chủ động) để gỡ thay đổi optimistic không được server ghi nhận
  const applyServerSnapshot = (data: any, opts?: { silent?: boolean; force?: boolean }) => {
    if (!data || typeof data !== 'object') return;
    const version = Number(data.version) || 0;
    const latest = latestServerSnapshotRef.current;
    if (!latest || version >= (Number(latest.version) || 0)) {
      latestServerSnapshotRef.current = data;
    }
    // Đang có thao tác ghi của chính mình → chờ, khi xong sẽ áp snapshot mới nhất (tránh giật lùi UI optimistic)
    if (pendingWritesRef.current > 0) return;
    const snap = latestServerSnapshotRef.current;
    const snapVersion = Number(snap.version) || 0;
    if (snapVersion > 0 && (opts?.force ? snapVersion < lastAppliedVersionRef.current : snapVersion <= lastAppliedVersionRef.current)) return;
    lastAppliedVersionRef.current = snapVersion;

    // Giữ tombstones server để lọc các sự kiện optimistic đến muộn
    if (snap.tombstones && typeof snap.tombstones === 'object') {
      for (const [k, v] of Object.entries(snap.tombstones)) {
        const t = Number(v) || 0;
        if (t > (cartTombstonesRef.current.get(k) || 0)) {
          cartTombstonesRef.current.set(k, t);
        }
      }
    }
    if (Array.isArray(snap.draft_cart)) {
      const serverCart = snap.draft_cart;
      cartItemsRef.current = serverCart;
      setCartItems(prev => (JSON.stringify(prev) === JSON.stringify(serverCart) ? prev : serverCart));
    }
    if (Array.isArray(snap.pregen_places)) {
      const serverPlaces = snap.pregen_places;
      setPregenPlaces(prev => (JSON.stringify(prev) === JSON.stringify(serverPlaces) ? prev : serverPlaces));
    }

  };

  // Lấy lại giỏ hàng chuẩn từ server (resync khi kết nối lại / quay lại app / poll dự phòng)
  const fetchSharedCart = async (tripId: string | null = draftTripIdRef.current, opts?: { silent?: boolean }) => {
    if (!tripId) return;
    try {
      const res: any = await api.get(`/trips/${tripId}/shared-cart`, {
        params: params.token ? { invite_token: params.token } : undefined,
        headers: params.token ? { 'x-invite-token': params.token } : undefined,
      });
      if (draftTripIdRef.current !== tripId) return;
      if (res.data?.finalized_trip_id) {
        router.replace(APP_ROUTES.TRIP_DETAIL(res.data.finalized_trip_id) as any);
        return;
      }
      applyServerSnapshot(res.data, { ...opts, force: true });
    } catch (e) {
      // Im lặng khi resync
    }
  };

  // Ghi thao tác giỏ hàng lên server — xếp hàng tuần tự để giữ đúng thứ tự và tránh tự xung đột ghi
  const persistSharedCart = (body: Record<string, any>) => {
    const tripId = draftTripIdRef.current;
    if (!tripId) return;
    pendingWritesRef.current += 1;
    writeQueueRef.current = writeQueueRef.current.then(async () => {
      let failed = false;
      try {
        const res: any = await api.put(`/trips/${tripId}/shared-cart`, body);
        if (draftTripIdRef.current === tripId) applyServerSnapshot(res?.data);
      } catch (err: any) {
        failed = true;
        console.warn('Failed to update shared-cart:', err?.message);
        if (err?.response?.status === 403 && draftTripIdRef.current === tripId) {
          setErrorMsg(parseErrorMessage(err, 'Bạn chưa có quyền chỉnh sửa giỏ hàng nhóm này.'));
        }
      } finally {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
      }
      if (pendingWritesRef.current === 0 && draftTripIdRef.current === tripId) {
        // Lỗi → lấy lại bản chuẩn để gỡ thay đổi optimistic sai; thành công → áp snapshot mới nhất đã nhận
        if (failed) await fetchSharedCart(tripId);
        else applyServerSnapshot(latestServerSnapshotRef.current);
      }
    });
  };

  // Ghi thay đổi (lịch/ngày/giờ/chi phí/thêm hàng loạt) lên server: item đã có → update_items, item mới → add
  const syncCartToDraft = (prevCart: typeof cartItems, updatedCart: typeof cartItems) => {
    if (!draftTripIdRef.current) return;
    const prevKeys = new Set(prevCart.flatMap(it => getPlaceKeys(it)));
    const added = updatedCart.filter(it => !getPlaceKeys(it).some(k => prevKeys.has(k)));
    // Chỉ gửi item thực sự đổi để không ghi đè thay đổi đồng thời của người khác trên item khác
    const prevById = new Map(prevCart.map(it => [it.place?.id, it]));
    const changed = updatedCart.filter(it => {
      if (added.includes(it) || prevCart.includes(it)) return false;
      const before = prevById.get(it.place?.id);
      return !before || JSON.stringify({ ...before, updated_at: 0 }) !== JSON.stringify({ ...it, updated_at: 0 });
    });
    if (added.length > 1) {
      // Thêm hàng loạt: 1 request (legacy body chỉ chứa item mới, action 'add') — server giữ nguyên phần giỏ còn lại
      persistSharedCart({ draft_cart: added, action: 'add' });
    } else if (added.length === 1) {
      persistSharedCart({ op: { type: 'add', item: added[0] } });
    }
    if (changed.length > 0) persistSharedCart({ op: { type: 'update_items', items: changed } });
  };

  // Cập nhật giỏ hàng cục bộ (sửa ngày/thứ tự/chi phí...) và ghi lên server khi đang ở phòng nhóm
  const updateCartItems = (mutator: (prev: typeof cartItems) => typeof cartItems) => {
    const prevCart = cartItemsRef.current;
    const next = mutator(prevCart);
    if (next === prevCart) return;
    cartItemsRef.current = next;
    setCartItems(next);
    syncCartToDraft(prevCart, next);
  };

  const fetchPregenPlaces = async () => {
    setLoadingPregen(true);
    setErrorMsg('');
    let finalPlaces: PlaceItem[] = [];
    const isProReq = useProWorkspace;
    try {
      const res = await api.post('/trips/pregen-places', {
        ...(typeof draftTripId === 'string' && draftTripId.trim() ? { trip_id: draftTripId } : {}),
        destination_city: destinationCity,
        days_count: daysCount,
        budget_total: budgetTotal,
        budget_breakdown: budgetBreakdown,
        preferences: { ...Object.fromEntries(selectedPrefs.map(pref => [pref, true])), use_local_data: isProReq },
        traveler_type: travelerType,
        traveler_count: travelerCount,
        special_requirements: specialRequirements,
        is_ai_pro: isProReq,
        use_pro_workspace: Boolean(useProWorkspace),
      }, { timeout: 45000 });
      if (res.data?.places && Array.isArray(res.data.places) && res.data.places.length > 0) {
        finalPlaces = res.data.places;
      } else {
        const fallback = getCuratedPlacesForCity(destinationCity);
        finalPlaces = fallback.length > 0 ? fallback : [];
      }
    } catch (err: any) {
      console.warn('Pregen places error:', err?.message);
      if (err?.response?.data?.places && Array.isArray(err.response.data.places) && err.response.data.places.length > 0) {
        finalPlaces = err.response.data.places;
      } else {
        const fallback = getCuratedPlacesForCity(destinationCity);
        finalPlaces = fallback && fallback.length > 0 ? fallback : [];
        setErrorMsg('Chưa thể lấy danh sách mới nhất từ AI. Bạn có thể nhấn Thử lại lấy gợi ý AI hoặc tự thêm địa điểm thủ công!');
      }
    } finally {
      if (finalPlaces.length > 0) {
        setPregenPlaces(finalPlaces);
        if (draftTripId) {
          persistSharedCart({ pregen_places: finalPlaces });
          draftSendRef.current('pregen_places_updated', { places: finalPlaces });
        }
      }
      setLoadingPregen(false);
    }
  };

  const handleAddToCart = (place: PlaceItem, option: 'auto' | 'manual' = 'auto', customCost?: number | null) => {
    const defaultCost = place.estimated_cost ?? null;
    const finalCost = customCost !== undefined ? customCost : defaultCost;
    const addedByName = user?.user_metadata?.display_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'Tôi';
    const addedById = user?.id;

    // Tính trên giỏ mới nhất (ref) và gửi broadcast/ghi server NGOÀI updater của setState
    // (updater có thể chạy 2 lần ở StrictMode → gửi trùng)
    const prev = cartItemsRef.current;
    const match = prev.find(item =>
      item.place.id === place.id ||
      (normalizePlaceKey(item.place.name) === normalizePlaceKey(place.name) && item.place.category === place.category)
    );
    if (match) {
      const delTime = Date.now();
      const delKeys = getPlaceKeys(match);
      delKeys.forEach(k => cartTombstonesRef.current.set(k, delTime));

      const updated = prev.filter(item => item !== match);
      cartItemsRef.current = updated;
      setCartItems(updated);
      broadcastCartAction({
        type: 'cart_item_removed',
        placeId: match.place.id,
        placeName: match.place.name,
        deletedKeys: delKeys,
        deleted_at: delTime,
      });
    } else {
      const now = Date.now();
      const addKeys = getPlaceKeys(place);
      addKeys.forEach(k => cartTombstonesRef.current.delete(k));

      const newItem = {
        place,
        pricing_option: option,
        custom_cost: finalCost,
        day_number: 0,
        order_index: prev.length + 1,
        added_by_name: addedByName,
        added_by_id: addedById,
        updated_at: now,
      };
      const updated = [...prev, newItem];
      cartItemsRef.current = updated;
      setCartItems(updated);
      broadcastCartAction({
        type: 'cart_item_added',
        item: newItem,
        placeId: place.id,
      });
    }
  };

  const handleClearCart = () => {
    const now = Date.now();
    const allDeletedKeys: string[] = [];
    cartItemsRef.current.forEach(it => {
      getPlaceKeys(it).forEach(k => {
        cartTombstonesRef.current.set(k, now);
        allDeletedKeys.push(k);
      });
    });
    cartItemsRef.current = [];
    setCartItems([]);
    broadcastCartAction({
      type: 'cart_cleared',
      deletedKeys: allDeletedKeys,
    });
  };

  // Thêm địa điểm thủ công theo ý muốn (hỗ trợ vị trí chuẩn từ link Google Maps)
  const handleAddNewCustomPlace = () => {
    if (!customPlaceTitle.trim()) return;
    const costText = customPlaceCost.replace(/\D/g, '');
    const costNum = costText ? Number(costText) : null;
    const center = getCityCenterCoords(destinationCity);
    const finalLat = customPlaceCoords?.lat ?? (center.lat + (Math.random() - 0.5) * 0.02);
    const finalLng = customPlaceCoords?.lng ?? (center.lng + (Math.random() - 0.5) * 0.02);

    const newCustomPlace: PlaceItem = {
      id: `custom-p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: customPlaceTitle.trim(),
      category: customPlaceCategory,
      city: destinationCity,
      address: customPlaceAddress.trim() || destinationCity,
      estimated_cost: costNum,
      lat: finalLat,
      lng: finalLng,
    };
    handleAddToCart(newCustomPlace, 'manual', costNum);
    setShowCustomPlaceModal(false);
    setCustomPlaceTitle('');
    setCustomPlaceCost('');
    setCustomPlaceAddress('');
    setCustomPlaceGmapsUrl('');
    setCustomPlaceCoords(null);
    setGmapsResolveSuccess(false);
  };

  // Lắng nghe params.draft_id nếu người dùng mở từ link mời nhóm cùng chọn giỏ hàng
  useEffect(() => {
    const draftId = params.draft_id;
    if (!draftId) {
      setHydratedDraftId(null);
      return;
    }
    setHydratedDraftId(null);
    setPregenPlaces([]);

    setDraftTripId(draftId);
    draftTripIdRef.current = draftId;
    setStep(4);
    setUseProWorkspace(true);

    let cancelled = false;
    const joinAndFetchDraft = async () => {
      if (params.token) {
        setDraftShareToken(params.token);
        try {
          // Server trả 200 { already_member } cho cả chủ chuyến đi / người đã là thành viên
          await api.put(`/trips/join/${params.token}`);
        } catch (e: any) {
          if (cancelled) return;
          setErrorMsg(parseErrorMessage(e, 'Không thể tham gia nhóm chọn giỏ hàng. Link mời không hợp lệ hoặc đã hết hạn.'));
          return;
        }
      }
      if (cancelled) return;

      try {
        const res: any = await api.get(`/trips/${draftId}`);
        const t = res.data;
        if (t?.status && t.status !== 'draft') {
          router.replace(APP_ROUTES.TRIP_DETAIL(draftId) as any);
          return;
        }
        if (t) {
          if (t.user_id) setDraftOwnerId(t.user_id);
          if (t.destination_city) setDestinationCity(t.destination_city);
          setManualBudgetTotal(Number(t.budget_total) || null);
          if (t.budget_breakdown) {
            const b = t.budget_breakdown;
            setBudgetBreakdown({
              transport: Number(b.transport) || 0,
              accommodation: Number(b.accommodation) || 0,
              dining: Number(b.dining ?? b.food) || 0,
              cafe: Number(b.cafe) || 0,
              entertainment: Number(b.entertainment) || 0,
            });
          }
          if (t.start_date) setStartDate(t.start_date);
          if (t.end_date) setEndDate(t.end_date);
          const remoteCart = t.shared_cart || t.preferences?.draft_cart;
          if (remoteCart && Array.isArray(remoteCart)) {
            setCartItems(remoteCart.map((item: (typeof cartItems)[number]) => {
              if (item.pricing_option === 'manual' || !item.place?.id) return item;
              const place = withoutLegacyGeneratedPrice(item.place);
              return place === item.place ? item : { ...item, place, custom_cost: null };
            }));
          }
          const remotePlaces = t.pregen_places || t.preferences?.pregen_places;
          if (remotePlaces && Array.isArray(remotePlaces) && remotePlaces.length > 0) {
            setPregenPlaces(remotePlaces.map(withoutLegacyGeneratedPrice));
          }

          setHydratedDraftId(draftId);
        }
      } catch (e) {}

      // Giỏ hàng chuẩn (có version + tombstones) từ server
      if (!cancelled) await fetchSharedCart(draftId, { silent: true });
    };
    joinAndFetchDraft();
    return () => { cancelled = true; };
  }, [params.draft_id, params.token]);

  // Tự động lấy danh sách gợi ý địa điểm nếu vào Pro Workspace và chưa có địa điểm
  useEffect(() => {
    if (params.token || isGroupMember || (params.draft_id && hydratedDraftId !== params.draft_id)) return;
    if (useProWorkspace && canAccessWorkspace && pregenPlaces.length === 0 && !loadingPregen && destinationCity) {
      fetchPregenPlaces();
    }
  }, [useProWorkspace, canAccessWorkspace, destinationCity, isGroupMember, params.token, params.draft_id, hydratedDraftId, pregenPlaces.length]);

  // Realtime: topic cố định draft-cart:${draftTripId} — presence theo user.id, broadcast tức thì giữa các thành viên
  // và shared_cart_synced do server phát sau mỗi lần ghi giỏ hàng thành công (server là nguồn chuẩn)
  const myDraftPresence = useMemo(() => (user?.id ? {
    user_id: user.id,
    display_name: user?.user_metadata?.display_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'Thành viên',
    avatar_url: user?.user_metadata?.avatar_url || null,
  } : undefined), [user?.id, user?.user_metadata?.display_name, user?.user_metadata?.full_name, user?.user_metadata?.avatar_url, user?.email]);

  const { send: draftSend } = useRealtimeChannel(draftTripId ? draftCartTopic(draftTripId) : null, {
    presenceKey: user?.id,
    presenceState: myDraftPresence,
    onPresence: (members) => {
      // Đếm theo người (user_id), không theo số kết nối/tab
      const seen = new Set<string>();
      const unique: any[] = [];
      for (const m of members) {
        const uid = m?.user_id || m?.presence_key;
        if (uid && !seen.has(uid)) {
          seen.add(uid);
          unique.push(m);
        }
      }
      setOnlineMembers(unique);
    },
    onResync: () => {
      fetchSharedCart();
    },
    onBroadcast: {
      cart_item_added: (payload: any) => {
        if (payload?.item && payload.senderId !== user?.id) {
          getPlaceKeys(payload.item).forEach(k => cartTombstonesRef.current.delete(k));

          setCartItems(prev => {
            const exists = prev.some(it =>
              it.place.id === payload.item.place.id ||
              (normalizePlaceKey(it.place.name) === normalizePlaceKey(payload.item.place.name) && it.place.category === payload.item.place.category)
            );
            if (exists) return prev;
            return [...prev, payload.item];
          });
          const sender = payload.senderName || 'Thành viên';
          showGroupToast(`👥 ${sender} vừa thêm "${payload.item.place?.name || 'địa điểm'}" vào giỏ hàng!`);
        }
      },
      cart_item_removed: (payload: any) => {
        if ((payload?.placeId || payload?.deletedKeys) && payload.senderId !== user?.id) {
          const delTime = payload.deleted_at || Date.now();
          if (Array.isArray(payload.deletedKeys)) {
            payload.deletedKeys.forEach((k: string) => cartTombstonesRef.current.set(k, delTime));
          }
          if (payload.placeId) cartTombstonesRef.current.set(payload.placeId, delTime);
          if (payload.placeName) cartTombstonesRef.current.set(`name_${normalizePlaceKey(payload.placeName)}`, delTime);

          setCartItems(prev => prev.filter(it => {
            const itKeys = getPlaceKeys(it);
            const isMatch = itKeys.some(k =>
              (payload.deletedKeys && payload.deletedKeys.includes(k)) ||
              k === payload.placeId ||
              k === `name_${normalizePlaceKey(payload.placeName || '')}`
            );
            return !isMatch;
          }));
          const sender = payload.senderName || 'Thành viên';
          const pName = payload.placeName || 'địa điểm';
          showGroupToast(`👥 ${sender} vừa bỏ "${pName}" khỏi giỏ hàng!`);
        }
      },
      cart_cleared: (payload: any) => {
        if (payload?.senderId !== user?.id) {
          const now = Date.now();
          cartItemsRef.current.forEach(it => {
            getPlaceKeys(it).forEach(k => cartTombstonesRef.current.set(k, now));
          });
          setCartItems([]);
          const sender = payload?.senderName || 'Thành viên';
          showGroupToast(`👥 ${sender} đã làm trống giỏ hàng!`);
        }
      },
      pregen_places_updated: (payload: any) => {
        if (payload?.places && Array.isArray(payload.places) && payload.places.length > 0) {
          setPregenPlaces(payload.places);
        }
      },
      trip_finalized: (payload: any) => {
        if (payload?.tripId) {
          showGroupToast('🎉 Trưởng nhóm đã chốt lịch trình! Đang cùng bạn chuyển sang chuyến đi...');
          // Dùng ref để có thể cancel khi component unmount (tránh navigate sau khi unmount)
          finalizeNavTimerRef.current = setTimeout(() => {
            const redirectUrl = payload.redirectUrl || APP_ROUTES.TRIP_DETAIL(payload.tripId);
            router.replace(redirectUrl as any);
          }, 800);
        }
      },
      // Server: giỏ hàng chuẩn (có version) sau mỗi lần ghi thành công của bất kỳ ai
      shared_cart_synced: (payload: any) => {
        if (payload?.tripId && payload.tripId !== draftTripIdRef.current) return;
        applyServerSnapshot(payload);
      },
    },
  });
  draftSendRef.current = draftSend;

  // Server: thông báo khi có thành viên tham gia / rời nhóm
  useRealtimeChannel(draftTripId ? tripTopic(draftTripId) : null, {
    onBroadcast: {
      members_updated: (data: any) => {
        if (!data || (data.user_id && data.user_id === user?.id)) return;
        const name = data.display_name || 'Một thành viên';
        if (data.reason === 'joined') {
          showGroupToast(`👥 ${name} vừa tham gia nhóm`, 3500);
        } else if (data.reason === 'left' || data.reason === 'removed') {
          // Gỡ ngay khỏi danh sách online, không chờ presence sync
          if (data.user_id) {
            setOnlineMembers(prev => prev.filter(m => (m?.user_id || m?.presence_key) !== data.user_id));
          }
          showGroupToast(`👋 ${name} đã rời nhóm`, 3500);
        }
      },
    },
  });

  // Đổi phòng → reset trạng thái đồng bộ của phòng cũ
  useEffect(() => {
    lastAppliedVersionRef.current = 0;
    latestServerSnapshotRef.current = null;
    setOnlineMembers([]);
  }, [draftTripId]);

  // Dự phòng: đồng bộ lại chậm mỗi 20 giây khi đang ở phòng chọn chung (realtime là kênh chính)
  useEffect(() => {
    if (!draftTripId || step !== 4) return;
    fetchSharedCart(draftTripId, { silent: true });
    const interval = setInterval(() => {
      fetchSharedCart(draftTripId);
    }, 20000);
    return () => clearInterval(interval);
  }, [draftTripId, step]);

  // Mở modal tạo nhóm / mời bạn bè cùng chọn giỏ hàng
  // Tạo link mời cho phòng nhóm; lỗi → hiện trong modal kèm nút Thử lại (không hiện link hỏng)
  const createDraftInvite = async (tripId: string) => {
    setInviteError(null);
    setIsCreatingInvite(true);
    try {
      const collabRes = await api.post(`/trips/${tripId}/collaborators`);
      const token = collabRes.data?.invite_token;
      if (typeof token !== 'string' || !token.trim()) {
        throw new Error('Máy chủ chưa trả mã mời. Vui lòng thử lại.');
      }
      setDraftShareToken(token);
    } catch (err: any) {
      // Thông báo thân thiện; chỉ dùng chi tiết từ server nếu đủ ý nghĩa
      const fallback = 'Không thể tạo link mời. Vui lòng thử lại.';
      const parsed = parseErrorMessage(err, fallback);
      setInviteError(parsed.trim().length < 4 ? fallback : parsed);
    } finally {
      setIsCreatingInvite(false);
    }
  };

  const handleOpenDraftGroupModal = async () => {
    if (draftTripId) {
      setShowGroupModal(true);
      if (!draftShareToken && !isCreatingInvite && isGroupDraftOwner) {
        createDraftInvite(draftTripId);
      }
      return;
    }

    setIsCreatingDraftGroup(true);
    try {
      const formattedCartItems = cartItems.map((it, idx) => ({
        place: it.place,
        pricing_option: it.pricing_option,
        custom_cost: it.custom_cost,
        day_number: it.day_number || 0,
        order_index: idx + 1,
      }));

      const res = await api.post('/trips', {
        title: title || `Chuyến đi ${destinationCity} (Đang chọn địa điểm)`,
        destination_city: destinationCity,
        start_date: startDate,
        end_date: endDate,
        budget_total: budgetTotal,
        budget_breakdown: budgetBreakdown,
        traveler_count: travelerCount,
        traveler_type: travelerType,
        creation_mode: 'manual',
        use_pro_workspace: true,
        is_ai_pro: true,
        is_draft: true,
        preferences: {
          ...selectedPrefs,
          selected_prefs: selectedPrefs,
          use_local_data: true,
          special_requirements: specialRequirements,
          creation_mode: 'manual',
          draft_cart: cartItems,
          workspace_stage: 'collecting',
          pregen_places: pregenPlaces,
          is_ai_pro: true,
          ai_tier: 'pro',
          use_pro_workspace: true,
        },
        cart_items: formattedCartItems,
      }, { timeout: 120000 });

      const newTrip = res.data;
      const tripId = newTrip?.id;
      if (typeof tripId !== 'string' || !tripId.trim()) {
        throw new Error('Máy chủ chưa trả mã chuyến đi. Vui lòng kiểm tra danh sách chuyến đi trước khi thử tạo lại.');
      }
      setDraftTripId(tripId);
      draftTripIdRef.current = tripId;
      setDraftOwnerId(newTrip.user_id || user?.id || null);

      setShowGroupModal(true);
      await createDraftInvite(tripId);
    } catch (err: any) {
      setErrorMsg(parseErrorMessage(err, 'Không thể khởi tạo nhóm lúc này. Vui lòng kiểm tra lại ngân sách hoặc thông tin!'));
    } finally {
      setIsCreatingDraftGroup(false);
    }
  };

  // ── LẮNG NGHE SỰ KIỆN CLICK THÊM GIỎ TỪ BẢN ĐỒ BƯỚC 4A ──
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const handleMapMessage = (e: MessageEvent) => {
      if (e.source !== cartMapIframeRef.current?.contentWindow || !e.data || typeof e.data !== 'object') return;
      if (e.data.type === 'MAP_TOGGLE_CART' && e.data.placeId) {
        const target = deduplicatedPool.find((p: any) => p.id === e.data.placeId);
        if (target) {
          handleAddToCart(target);
        }
      } else if (e.data.type === 'MAP_HOVER_PLACE' && e.data.placeId) {
        setHoveredPoolPlaceId(e.data.placeId);
      }
    };
    window.addEventListener('message', handleMapMessage);
    return () => window.removeEventListener('message', handleMapMessage);
  }, [deduplicatedPool]);

  const cartMapSelectedIds = useMemo(() => filteredPoolPlaces.filter((p) =>
      cartItems.some((it) =>
        it.place.id === p.id ||
        (normalizePlaceKey(it.place.name) === normalizePlaceKey(p.name) && it.place.category === p.category)
      )).map(p => p.id), [filteredPoolPlaces, cartItems]);
  const syncCartMapSelection = useCallback(() => {
    cartMapIframeRef.current?.contentWindow?.postMessage({ type: 'SYNC_CART_SELECTION', ids: cartMapSelectedIds }, '*');
  }, [cartMapSelectedIds]);
  useEffect(syncCartMapSelection, [syncCartMapSelection]);

  // ── HTML GOOGLE MAPS TILES CHO BƯỚC 4A (KHO GỢI Ý & GIỎ HÀNG) ──
  const cartMapIframeHTML = useMemo(() => {
    const validPlaces = filteredPoolPlaces.filter((p: any) => p.lat && p.lng);
    const center = getCityCenterCoords(destinationCity);

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { margin:0; padding:0; box-sizing:border-box; }
    html, body, #map { width:100%; height:100%; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .map-pin {
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 50%;
      box-shadow: 0 4px 10px rgba(0,0,0,0.3);
      cursor: pointer;
      transition: transform 0.2s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      position: relative;
    }
    .map-pin:hover {
      transform: scale(1.24);
      z-index: 9999 !important;
    }
    .pin-badge {
      display: none;
      position: absolute;
      top: -4px;
      right: -4px;
      background: #137333;
      color: white;
      font-size: 9px;
      font-weight: 900;
      width: 15px;
      height: 15px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 1.5px solid white;
    }
    .map-pin.in-cart { --pin-bg: #137333; }
    .map-pin.in-cart .pin-badge { display: block; }
    .cart-toggle { width:100%; padding:7px 10px; border-radius:8px; border:none; cursor:pointer; font-weight:800; font-size:11px; background:#0c77b0; color:#fff; }
    .cart-toggle.in-cart { background:#E6F4EA; color:#137333; }
    .leaflet-popup-content-wrapper {
      border-radius: 14px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.2);
      padding: 0;
      overflow: hidden;
    }
    .leaflet-popup-content {
      margin: 0;
      line-height: 1.4;
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var map = L.map('map', { zoomControl: false }).setView([${center.lat}, ${center.lng}], 13);
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
      maxZoom: 20,
      attribution: '© Google Maps'
    }).addTo(map);

    var markersMap = new Map();
    var places = ${JSON.stringify(validPlaces.map(place => ({ ...place, is_pro_local_data: isProLocalPlace(place), displayPrice: formatPlacePrice(place) }))).replace(/</g, '\\u003c')};
    var cartSet = new Set();

    function syncMarker(marker, id) {
      var inCart = cartSet.has(id);
      marker.getElement()?.querySelector('.map-pin')?.classList.toggle('in-cart', inCart);
      var button = marker.getPopup()?.getElement()?.querySelector('.cart-toggle');
      if (button) {
        button.classList.toggle('in-cart', inCart);
        button.textContent = inCart ? '✓ Đã trong giỏ (Bấm để bỏ)' : '+ Thêm vào giỏ';
      }
    }

    var categoryColors = {
      dining: '#EA4335',
      cafe: '#B06000',
      hotel: '#8E24AA',
      accommodation: '#8E24AA',
      attraction: '#137333',
      experience: '#1A73E8',
      default: '#1A73E8'
    };

    var categoryIcons = {
      dining: '🍽️',
      cafe: '☕',
      hotel: '🏨',
      accommodation: '🏨',
      attraction: '🏔️',
      experience: '✨',
      default: '📍'
    };

    var categoryNames = {
      dining: 'Ăn uống',
      cafe: 'Cà phê',
      hotel: 'Khách sạn',
      accommodation: 'Khách sạn',
      attraction: 'Tham quan',
      experience: 'Trải nghiệm',
      rental: 'Thuê xe',
      transport: 'Di chuyển',
      default: 'Địa điểm'
    };

    var bounds = [];

    places.forEach(function(p) {
      if (!p.lat || !p.lng) return;
      var cat = (p.category || 'default').toLowerCase();
      var color = categoryColors[cat] || categoryColors.default;
      var icon = categoryIcons[cat] || categoryIcons.default;
      var costFormatted = p.displayPrice;

      var html = '<div class="map-pin" style="width:34px; height:34px; background-color:var(--pin-bg,' + color + '); border:2.5px solid white;">' +
        '<span style="font-size:14px;">' + icon + '</span>' +
        '<span class="pin-badge">✓</span>' +
        '</div>';

      var customIcon = L.divIcon({
        html: html,
        className: 'custom-leaflet-pin',
        iconSize: [34, 34],
        iconAnchor: [17, 17],
        popupAnchor: [0, -18]
      });

      var marker = L.marker([p.lat, p.lng], { icon: customIcon }).addTo(map);
      markersMap.set(p.id, marker);
      bounds.push([p.lat, p.lng]);

      var popupHtml = '<div style="padding:12px; min-width:210px; max-width:260px;">' +
        (p.is_pro_local_data ? '<div data-testid="map-pro-data-badge" style="display:inline-block; padding:3px 8px; margin-bottom:6px; border-radius:6px; background:#FEF3C7; border:1px solid #F59E0B; color:#92400E; font-size:11px; font-weight:800;">👑 Độc quyền Pro</div>' : '') +
        '<div style="font-size:10px; font-weight:800; color:' + color + '; margin-bottom:2px;">' + icon + ' ' + (categoryNames[cat] || 'Địa điểm') + '</div>' +
        '<div style="font-size:13px; font-weight:800; color:#202124; margin-bottom:4px;">' + p.name + '</div>' +
        '<div style="font-size:11px; font-weight:800; color:#137333; margin-bottom:4px;">' + costFormatted + '</div>' +
        (p.address ? '<div style="font-size:10px; color:#5F6368; margin-bottom:8px;">📍 ' + p.address + '</div>' : '') +
        '<button type="button" class="cart-toggle">+ Thêm vào giỏ</button>' +
        '</div>';

      marker.bindPopup(popupHtml);
      marker.on('popupopen', function(event) {
        var button = event.popup.getElement().querySelector('.cart-toggle');
        button.onclick = function() {
          window.parent.postMessage({ type: 'MAP_TOGGLE_CART', placeId: p.id }, '*');
        };
        syncMarker(marker, p.id);
      });

      marker.on('mouseover', function() {
        window.parent.postMessage({ type: 'MAP_HOVER_PLACE', placeId: p.id }, '*');
      });
    });

    if (bounds.length > 0) {
      map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
    }

    // Lắng nghe lệnh từ React Native (highlight place khi hover card)
    window.addEventListener('message', function(e) {
      if (e.source !== window.parent || !e.data || typeof e.data !== 'object') return;
      if (e.data.type === 'SYNC_CART_SELECTION' && Array.isArray(e.data.ids)) {
        cartSet = new Set(e.data.ids);
        markersMap.forEach(syncMarker);
      } else if (e.data.type === 'PAN_TO_PLACE' && e.data.placeId) {
        var m = markersMap.get(e.data.placeId);
        if (m) {
          map.panTo(m.getLatLng(), { animate: true, duration: 0.6 });
          m.openPopup();
        }
      }
    });
  </script>
</body>
</html>`;
  }, [filteredPoolPlaces, destinationCity]);

  const handleDragStart = (placeId: string, e: any) => {
    setDraggedPlaceId(placeId);
    if (Platform.OS === 'web' && e && e.dataTransfer) {
      e.dataTransfer.setData('text/plain', placeId);
      e.dataTransfer.effectAllowed = 'move';
    }
  };

  const handleDragEnd = () => {
    setDraggedPlaceId(null);
    setDragOverTarget(null);
  };

  const handleDropOnDay = (targetDay: number, e: any) => {
    if (Platform.OS === 'web' && e && e.preventDefault) e.preventDefault();
    const placeId = draggedPlaceId || (e?.dataTransfer ? e.dataTransfer.getData('text/plain') : null);
    if (placeId) {
      handleMoveItemDay(placeId, targetDay);
      setActiveScheduleDay(targetDay);
    }
    setDraggedPlaceId(null);
    setDragOverTarget(null);
  };

  const handleDropOnUnassigned = (e: any) => {
    if (Platform.OS === 'web' && e && e.preventDefault) e.preventDefault();
    const placeId = draggedPlaceId || (e?.dataTransfer ? e.dataTransfer.getData('text/plain') : null);
    if (placeId) {
      handleMoveItemDay(placeId, 0);
    }
    setDraggedPlaceId(null);
    setDragOverTarget(null);
  };

  const handleAutoDistributeDays = () => {
    updateCartItems(prev => {
      return prev.map((item, idx) => ({
        ...item,
        day_number: (idx % daysCount) + 1,
        order_index: Math.floor(idx / daysCount) + 1
      }));
    });
  };

  const handleReorderScheduleDayPlaces = (newWaypoints: RouteWaypoint[]) => {
    updateCartItems(prev => {
      const updated = [...prev];
      newWaypoints.forEach((wp, newIdx) => {
        const foundIdx = updated.findIndex(
          it => it.place.id === wp.id && Number(it.day_number) === Number(activeScheduleDay)
        );
        if (foundIdx !== -1) {
          updated[foundIdx] = {
            ...updated[foundIdx],
            order_index: newIdx + 1
          };
        }
      });
      return updated;
    });
  };

  const handleUpdateItemNights = (placeId: string, delta: number) => {
    updateCartItems(prev => prev.map(item => {
      if (item.place.id === placeId) {
        const currentNights = item.nights || 1;
        const newNights = Math.max(1, Math.min(currentNights + delta, Math.max(1, nightsCount)));
        return { ...item, nights: newNights };
      }
      return item;
    }));
  };

  const handleAddCustomPlace = async () => {
    if (!placeSearchQuery.trim()) return;
    const name = placeSearchQuery.trim();
    let lat = pregenPlaces[0]?.lat || 21.0285;
    let lng = pregenPlaces[0]?.lng || 105.8542;
    let address = `${name}, ${destinationCity}`;

    try {
      const res = await api.get(`/places/geocode?name=${encodeURIComponent(name)}&city=${encodeURIComponent(destinationCity)}`);
      if (res.data?.found && res.data.lat && res.data.lng) {
        lat = res.data.lat;
        lng = res.data.lng;
        if (res.data.address) address = res.data.address;
      }
    } catch (e) {
      // fallback
    }

    const customPlace: PlaceItem = {
      id: `custom_${Date.now()}`,
      name,
      category: 'dining' as any,
      city: destinationCity,
      address,
      lat,
      lng,
      estimated_cost: null,
      rating: 4.8,
      social_review_quote: 'Địa điểm theo yêu cầu của du khách',
    };
    handleAddToCart(customPlace, 'manual', customPlace.estimated_cost);
    setPlaceSearchQuery('');
  };

  const handleMoveItemDay = (placeId: string, newDay: number) => {
    updateCartItems(prev => {
      const targetDayItems = prev.filter(it => it.day_number === newDay && it.place.id !== placeId);
      return prev.map(it => {
        if (it.place.id === placeId) {
          return { ...it, day_number: newDay, order_index: targetDayItems.length + 1 };
        }
        return it;
      });
    });
  };

  const handleReorderItem = (placeId: string, direction: 'up' | 'down') => {
    updateCartItems(prev => {
      const item = prev.find(it => it.place.id === placeId);
      if (!item) return prev;
      const sameDayItems = prev.filter(it => it.day_number === item.day_number).sort((a, b) => a.order_index - b.order_index);
      const idx = sameDayItems.findIndex(it => it.place.id === placeId);
      const other = direction === 'up' ? sameDayItems[idx - 1] : sameDayItems[idx + 1];
      if (!other) return prev;
      // Hoán đổi order_index bằng object mới (không mutate state cũ)
      return prev.map(it => {
        if (it === item) return { ...it, order_index: other.order_index };
        if (it === other) return { ...it, order_index: item.order_index };
        return it;
      });
    });
  };

  const handleRemoveFromCart = (placeId: string) => {
    const prev = cartItemsRef.current;
    const match = prev.find(item => item.place.id === placeId);
    if (!match) return;
    const delTime = Date.now();
    const delKeys = getPlaceKeys(match);
    delKeys.forEach(k => cartTombstonesRef.current.set(k, delTime));
    const updated = prev.filter(item => item !== match);
    cartItemsRef.current = updated;
    setCartItems(updated);
    broadcastCartAction({
      type: 'cart_item_removed',
      placeId: match.place.id,
      placeName: match.place.name,
      deletedKeys: delKeys,
      deleted_at: delTime,
    });
  };

  const handleUpdateItemCost = (placeId: string, newCost: number) => {
    updateCartItems(prev => prev.map(item => item.place.id === placeId ? { ...item, custom_cost: newCost, pricing_option: 'manual' } : item));
    setEditingCostPlaceId(null);
  };

  const handleStartEditCost = (placeId: string, currentCost: number) => {
    setEditingCostPlaceId(placeId);
    setEditCostInput(String(currentCost));
  };

  const creatingTripRef = useRef(false);
  const createTripFromSelectedPlaces = async (mode: 'manual' | 'ai_auto' = 'manual') => {
    if (!isGroupDraftOwner || creatingTripRef.current) return;
    const selectedPlaces = cartItemsRef.current;
    if (!selectedPlaces.length) {
      setErrorMsg('Vui lòng chọn ít nhất một địa điểm trên Live Map.');
      return;
    }

    const tripPreferences = Object.fromEntries(PREFERENCE_OPTIONS.map(pref => [pref.id, selectedPrefs.includes(pref.id)]));
    const parsedStart = parseDate(startDate);
    const parsedEnd = parseDate(endDate);
    const cart = selectedPlaces.map((item, index) => ({
      ...item,
      order_index: item.order_index || index + 1,
      ...(item.day_number > 0 && item.startHour !== undefined
        ? getCalendarTimeRange(item.startHour, item.startMinute ?? 0, item.durationMinutes ?? 90)
        : {}),
    }));

    creatingTripRef.current = true;
    setErrorMsg('');
    setLoading(true);
    setLoadingStage(mode === 'manual' ? 4 : 0);
    const progress = mode === 'ai_auto'
      ? setInterval(() => setLoadingStage(stage => Math.min(stage + 1, LOADING_STAGES.length - 1)), 1800)
      : undefined;
    try {
      const { data } = await api.post('/trips', {
        title: title || 'Du hí ' + destinationCity,
        destination_city: destinationCity,
        start_date: parsedStart ? formatToISODate(parsedStart) : startDate,
        end_date: parsedEnd ? formatToISODate(parsedEnd) : endDate,
        budget_total: budgetTotal,
        budget_breakdown: budgetBreakdown,
        traveler_count: travelerCount,
        traveler_type: travelerType,
        preferences: { ...tripPreferences, is_ai_pro: true, ai_tier: 'pro', use_local_data: true, use_pro_workspace: true },
        health_conditions: healthConditions,
        special_requirements: specialRequirements,
        creation_mode: mode,
        is_finalizing: true,
        ...(mode === 'manual' && { keep_unscheduled_places: true }),
        is_ai_pro: true,
        use_pro_workspace: true,
        cart_items: cart,
        ...(draftTripId ? { draft_id: draftTripId } : {}),
      }, { timeout: 120000 });
      if (!data?.id) throw new Error('Máy chủ chưa trả mã chuyến đi.');
      await clearCache('trips');
      if (draftTripId) await broadcastTripFinalized(data.id).catch(() => {});
      router.replace(APP_ROUTES.TRIP_DETAIL(data.id) as any);
    } catch (err: any) {
      if (err.response?.data?.requires_premium || err.response?.data?.code === 'requires_premium') setShowPremiumModal(true);
      setErrorMsg(parseErrorMessage(err, 'Chưa tạo được chuyến đi. Vui lòng thử lại.'));
    } finally {
      if (progress) clearInterval(progress);
      creatingTripRef.current = false;
      setLoading(false);
    }
  };

  // Đọc params từ Smart Empty State hoặc liên kết ngoài để tự động điền
  useEffect(() => {
    if (params.city) {
      const cityDecoded = decodeURIComponent(params.city);
      const matchedCity = VIETNAMESE_CITIES.find(c => c.toLowerCase() === cityDecoded.toLowerCase()) || cityDecoded;
      setDestinationCity(matchedCity);
      setTitle(`Khám phá ${matchedCity}`);

      const daysCount = parseInt(params.days || '3', 10) || 3;
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const endDay = new Date(tomorrow);
      endDay.setDate(tomorrow.getDate() + (daysCount - 1));

      setStartDate(formatToISODate(tomorrow));
      setEndDate(formatToISODate(endDay));

      if (params.theme) {
        const themeDecoded = decodeURIComponent(params.theme);
        setSelectedPrefs(prev => Array.from(new Set([...prev, themeDecoded])));
      }
    }
  }, [params.city, params.days, params.budget, params.theme]);


  // Real-time validation for dates
  useEffect(() => {
    if (!startDate && !endDate) {
      setErrorMsg('');
      return;
    }
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    if (startDate) {
      const start = parseDate(startDate);
      if (start) {
        if (start < today) {
          setErrorMsg('Ngày đi không được ở quá khứ');
          return;
        }
      }
    }
    
    if (endDate) {
      const end = parseDate(endDate);
      if (end) {
        if (end < today) {
          setErrorMsg('Ngày về không được ở quá khứ');
          return;
        }
      }
    }
    
    if (startDate && endDate) {
      const start = parseDate(startDate);
      const end = parseDate(endDate);
      if (start && end) {
        if (start > end) {
          setErrorMsg('Ngày về phải sau ngày đi');
          return;
        }
      }
    }
    
    setErrorMsg('');
  }, [startDate, endDate]);

  // Clear budget errors when budget or traveler count changes to keep the Next/Submit button enabled
  useEffect(() => {
    setErrorMsg('');
  }, [budgetTotal, allocatedBudget, travelerCount]);

  const handleTravelerTypeChange = (value: string) => {
    setTravelerType(value);
    if (value === TravelerType.SOLO) setTravelerCount(1);
    else if (value === TravelerType.COUPLE) setTravelerCount(2);
    else if (travelerCount <= 2) setTravelerCount(4);
  };

  const handleNext = () => {
    if (step === 1) {
      if (!startDate || !endDate) {
        setErrorMsg('Vui lòng chọn ngày đi và ngày về');
        return;
      }
      
      const start = parseDate(startDate);
      const end = parseDate(endDate);
      if (!start || isNaN(start.getTime()) || !end || isNaN(end.getTime())) {
        setErrorMsg('Ngày đi hoặc ngày về không đúng định dạng');
        return;
      }
      
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (start < today) {
        setErrorMsg('Ngày đi không được ở quá khứ');
        return;
      }
      if (end < today) {
        setErrorMsg('Ngày về không được ở quá khứ');
        return;
      }
      if (start > end) {
        setErrorMsg('Ngày về phải sau ngày đi');
        return;
      }
    }
    if (step === 2) {
      if (allocatedBudget > budgetTotal) {
        setErrorMsg('Tổng các hạng mục đang vượt ngân sách. Hãy tăng tổng hoặc giảm phần phân bổ.');
        return;
      }
      if (budgetTotal <= 0) {
        setErrorMsg('Vui lòng nhập tổng ngân sách lớn hơn 0');
        return;
      }
      setErrorMsg('');
      if (!canAccessWorkspace) {
        setShowPremiumModal(true);
        return;
      }
      setUseProWorkspace(true);
      setStep(4);
      mainScrollViewRef.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    setErrorMsg('');
    setStep(prev => prev + 1);
    mainScrollViewRef.current?.scrollTo({ y: 0, animated: false });
  };

  const handlePrev = () => {
    setErrorMsg('');
    // Nếu đang ở Pro Workspace tại step 2, bấm quay lại hoặc chuyển mode
    setStep(prev => prev === 4 ? 2 : prev - 1);
    mainScrollViewRef.current?.scrollTo({ y: 0, animated: false });
  };

  if (loading) return <LoadingScreen stage={loadingStage} />;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: WEB_THEME.page }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <ScrollView
        ref={mainScrollViewRef}
        className="flex-1"
        nestedScrollEnabled={true}
        contentContainerStyle={{
          flexGrow: 1,
          padding: isMobile ? 16 : 24,
          paddingTop: safeTop,
          paddingBottom: safeBottom,
        }}
        keyboardShouldPersistTaps="always"
      >
        <View className={`w-full self-center gap-8 ${useProWorkspace && step === 4 ? 'max-w-[1360px]' : 'max-w-xl'}`}>
          {/* Top bar: back + step dots */}
          <View className="flex-row justify-between items-center">
            <Pressable
              onPress={() => router.push(APP_ROUTES.TRIPS as any)}
              className="flex-row items-center gap-1"
              style={{ cursor: 'pointer' as any }}
            >
              <ArrowLeft size={14} color={WEB_THEME.primary} />
              <Text
                className="text-xs font-bold"
                style={{ color: WEB_THEME.primary }}
              >
                Quay lại
              </Text>
            </Pressable>

            <View className="flex-row gap-1.5">
              {[1, 2, 4].map(idx => (
                <View
                  key={idx}
                  className="h-1.5 rounded-full"
                  style={{
                    width: 32,
                    backgroundColor: step >= idx
                      ? WEB_THEME.primary
                      : '#E5EAE7',
                  }}
                />
              ))}
            </View>
          </View>

          {/* Form card */}
          <View
            className="bg-white rounded-3xl p-8 gap-6"
            style={{
              borderWidth: 1,
              borderColor: 'rgba(15, 76, 92, 0.08)',
              boxShadow: '0 4px 20px rgba(15, 76, 92, 0.04)' as any,
            }}
          >
            {/* Error banner */}
            {!!errorMsg && (
              <View className="p-4 rounded-xl bg-brand-danger/10 border border-brand-danger/30 flex-col sm:flex-row gap-3 items-start sm:items-center justify-between">
                <View className="flex-row gap-2 items-start flex-1 min-w-[240px]">
                  <AlertTriangle size={18} color={BRAND_COLORS.danger} />
                  <Text className="text-brand-danger text-sm flex-1">{typeof errorMsg === 'string' ? errorMsg : (typeof (errorMsg as any)?.message === 'string' ? (errorMsg as any).message : 'Đã có lỗi xảy ra')}</Text>
                </View>
                {useProWorkspace && step === 4 && (
                  <View className="flex-row items-center gap-2">
                    <Pressable
                      testID="btn-retry-pregen-banner"
                      onPress={fetchPregenPlaces}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 active:opacity-90 flex-row items-center gap-1"
                    >
                      <Sparkles size={13} color="#FFFFFF" />
                      <Text className="text-xs font-bold text-white">🔄 Thử lại lấy gợi ý AI</Text>
                    </Pressable>
                    <Pressable
                      testID="btn-manual-add-place-banner"
                      onPress={() => setShowCustomPlaceModal(true)}
                      className="px-3 py-1.5 rounded-lg bg-brand-bgAlt border border-brand-line/60 active:opacity-80 flex-row items-center gap-1"
                    >
                      <Plus size={13} color={BRAND_COLORS.text} />
                      <Text className="text-xs font-bold text-brand-text">+ Thêm địa điểm thủ công</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            )}

            {/* ── STEP 1: Destination & Dates ── */}
            {step === 1 && (
              <Reveal>
                <View className="gap-6">
                  <Text
                    className="font-display font-extrabold text-2xl"
                    style={{ color: WEB_THEME.primary }}
                  >
                    Thông tin chuyến đi
                  </Text>

                  {/* Title (optional) */}
                  <View className="gap-1.5">
                    <Text className="text-sm font-bold text-brand-textSoft">Tên chuyến đi (Tùy chọn)</Text>
                    <TextInput
                      value={title}
                      onChangeText={setTitle}
                      placeholder={`Hành trình khám phá ${destinationCity}`}
                      className="w-full px-4 py-3 rounded-xl border border-brand-line text-sm bg-brand-bg text-brand-text"
                      placeholderTextColor={BRAND_COLORS.textMuted}
                    />
                  </View>
                  <TripDateRange
                    start={startDate} end={endDate} today={getTodayString()}
                    onChange={(start, end) => { setStartDate(start); setEndDate(end); }}
                  />
                {/* Traveler type */}
                <View className="gap-2">
                  <Text className="text-sm font-bold text-brand-textSoft">Loại thành viên</Text>
                  <View className="flex-row flex-wrap gap-2">
                    {TRAVELER_TYPES.map(t => (
                      <Pressable
                        key={t.value}
                        onPress={() => handleTravelerTypeChange(t.value)}
                        className={`px-4 py-2.5 rounded-xl border ${travelerType === t.value
                          ? 'bg-brand-primary border-brand-primary'
                          : 'bg-brand-bg border-brand-line'}`}
                      >
                        <Text
                          className={`text-sm font-semibold ${travelerType === t.value ? 'text-white' : 'text-brand-textSoft'}`}
                        >
                          {t.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  {(travelerType === TravelerType.SOLO || travelerType === TravelerType.COUPLE) && (
                    <Text className="text-xs font-semibold text-brand-primary">
                      {travelerType === TravelerType.SOLO
                        ? 'ℹ️ Đã tự động thiết lập 1 người (Đi một mình).'
                        : 'ℹ️ Đã tự động thiết lập 2 người (Cặp đôi).'}
                    </Text>
                  )}
                </View>

                {/* Traveler count (only for group/family/friends) */}
                {travelerType !== 'solo' && travelerType !== 'couple' && (
                  <View className="gap-1.5">
                    <Text className="text-sm font-bold text-brand-textSoft">Số lượng khách (Tối thiểu 3)</Text>
                    <TextInput
                      value={String(travelerCount)}
                      onChangeText={v => {
                        const n = parseInt(v) || 3;
                        setTravelerCount(n < 3 ? 3 : n);
                      }}
                      keyboardType="numeric"
                      className="w-full px-4 py-3 rounded-xl border border-brand-line text-sm font-semibold bg-brand-bg text-brand-text"
                      placeholderTextColor={BRAND_COLORS.textMuted}
                    />
                  </View>
                )}

                </View>
              </Reveal>
            )}

            {/* ── STEP 2: Travelers & Budget ── */}
            {step === 2 && (
              <Reveal>
                <View className="gap-6">
                  <Text
                    className="font-display font-extrabold text-2xl"
                    style={{ color: WEB_THEME.primary }}
                  >
                    Ngân sách
                  </Text>

                  {Number(params.budget) > 0 && (
                    <Text className="text-sm text-brand-textSoft">Ngân sách gợi ý {Number(params.budget).toLocaleString('vi-VN')} đ</Text>
                  )}
                  <BudgetBreakdown breakdown={budgetBreakdown} onChange={setBudgetBreakdown}
                    total={manualBudgetTotal} onTotalChange={setManualBudgetTotal} />
                  {canAccessWorkspace && (
                    <Text className="text-xs text-brand-textSoft">{paymentStatus?.annualUntil ? 'Live Map nằm trong gói Pro Gia Đình.' : 'Live Map dùng 1 lượt Pro khi bạn chốt chuyến đi.'}</Text>
                  )}
                </View>
              </Reveal>
            )}
            {/* ── STEP 4: Setup & Schedule (Pro Workspace or Standard AI) ── */}
            {step === 4 && (
              <Reveal>
                <View className="gap-6">
                  {/* Mode header / Group Collaboration Bar at the top of Step 4 */}
                  {!canAccessWorkspace ? (
                    <View className="p-4 rounded-2xl bg-[#FFFBF0] border border-[#F5D599] flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shadow-sm">
                      <View className="w-full sm:flex-1 gap-1">
                        <View className="flex-row items-center gap-1.5">
                          <Crown size={16} color={WEB_THEME.accent} />
                          <Text className="text-sm font-extrabold text-[#9A5B00]">
                            🌟 Chế độ Lập kế hoạch Chuyên sâu: Tự tay chọn địa điểm trên Bản đồ & Quản lý ngân sách 🔒
                          </Text>
                        </View>
                        <Text className="text-xs text-[#7A5210] leading-relaxed">
                          AI sinh kho địa điểm phong phú thực tế theo đúng sở thích và ngân sách vừa chọn. Bạn tự do nhặt vào giỏ, tạo nhóm cùng chọn và xem đường đi trực tiếp.
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => setShowPremiumModal(true)}
                        className="w-full sm:w-auto justify-center px-4 py-2.5 sm:px-3.5 sm:py-2 rounded-xl bg-brand-accent active:opacity-90 flex-row items-center gap-1.5 shadow-sm"
                      >
                        <Crown size={13} color="#FFFFFF" />
                        <Text className="text-xs font-bold text-white text-center whitespace-nowrap">Nâng cấp Pro để mở khóa</Text>
                      </Pressable>
                    </View>
                  ) : useProWorkspace ? (
                    <View className="p-3.5 rounded-2xl bg-white border border-brand-line/50 shadow-sm gap-2.5">
                      <View className="flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
                        <View className="flex-row items-center gap-2.5 flex-1 min-w-0">
                          <View className="w-9 h-9 rounded-xl bg-brand-primary items-center justify-center shadow-xs shrink-0">
                            <Crown size={17} color="#FFFFFF" />
                          </View>
                          <View className="flex-1 min-w-0">
                            <View className="flex-row items-center gap-2 flex-wrap">
                              <Text
                                numberOfLines={2}
                                className="text-xs sm:text-sm font-extrabold text-brand-text flex-shrink"
                              >
                                Không gian Chọn địa điểm & Lập lịch ViVu ({destinationCity})
                              </Text>
                              <View className="px-2 py-0.5 rounded-full bg-brand-primary/10 border border-brand-primary/20 shrink-0">
                                <Text className="text-[10px] font-bold text-brand-primary">
                                  {paymentStatus?.annualUntil ? '👑 Pro không giới hạn' : `⚡ Còn ${remainingTrips} lượt Pro`}
                                </Text>
                              </View>
                            </View>
                            <Text numberOfLines={2} className="text-[11px] text-brand-textSoft">
                              {draftTripId
                                ? `🟢 Phòng chọn chung đang hoạt động · ${collaboratorCount} thành viên trực tuyến`
                                : 'Chọn địa điểm vào giỏ hoặc mời bạn bè cùng chọn đồng bộ tức thì'}
                            </Text>
                            {draftTripId && onlineMembers.length > 0 && (
                              <Text testID="draft-online-members" numberOfLines={1} className="text-[11px] font-bold text-emerald-700">
                                {`👥 ${onlineMemberNames}`}
                              </Text>
                            )}
                          </View>
                        </View>

                        {/* Nút thao tác Nhóm & Thêm địa điểm */}
                        <View className="flex-row items-center gap-2 self-start sm:self-auto flex-wrap">
                          <Pressable
                            testID="btn-open-custom-place-modal"
                            onPress={() => setShowCustomPlaceModal(true)}
                            className="px-3 py-2 rounded-xl border flex-row items-center gap-1.5 active:opacity-80"
                            style={{
                              backgroundColor: '#F0F9FF',
                              borderColor: WEB_THEME.accent,
                            }}
                          >
                            <Plus size={13} color={WEB_THEME.accent} />
                            <Text
                              className="text-xs font-bold"
                              style={{ color: WEB_THEME.accent }}
                            >
                              + Tự thêm điểm
                            </Text>
                          </Pressable>

                          <Pressable
                            testID="btn-draft-group-collab"
                            onPress={handleOpenDraftGroupModal}
                            disabled={isCreatingDraftGroup}
                            className="px-3.5 py-2 rounded-xl flex-row items-center gap-1.5 shadow-xs active:opacity-90"
                            style={{
                              backgroundColor: draftTripId ? '#059669' : WEB_THEME.accent,
                            }}
                          >
                            {isCreatingDraftGroup ? (
                              <ActivityIndicator size="small" color="#FFFFFF" />
                            ) : (
                              <Users size={14} color="#FFFFFF" />
                            )}
                            <Text className="text-xs font-extrabold text-white">
                              {draftTripId ? `👥 Mời nhóm (${collaboratorCount})` : '👥 Tạo nhóm cùng chọn giỏ'}
                            </Text>
                          </Pressable>
                        </View>
                      </View>

                      {groupToastMsg && (
                        <View className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-300 flex-row items-center gap-2">
                          <Sparkles size={14} color="#059669" />
                          <Text className="text-xs font-bold text-emerald-800 flex-1">{groupToastMsg}</Text>
                        </View>
                      )}
                    </View>
                  ) : null}

                  {useProWorkspace && (
                    <View testID="local-data-automatic" className="p-4 rounded-2xl border border-brand-line bg-brand-bgAlt gap-2">
                      <Text className="text-sm font-bold text-brand-text">AI Pro tự động bổ sung địa điểm bản địa</Text>
                      <Text className="text-xs text-brand-textSoft">Địa điểm đã xác minh tại {destinationCity || 'điểm đến'} được ghép với địa điểm thông thường và loại trùng trước khi AI lập lịch trình.</Text>
                    </View>
                  )}

                  {/* PRO WORKSPACE VIEW */}
                  {useProWorkspace && canAccessWorkspace ? (
                    loadingPregen ? (
                      <View className="py-20 items-center justify-center gap-4 bg-brand-bgAlt/50 rounded-3xl border border-dashed border-brand-line/60">
                        <ActivityIndicator size="large" color={WEB_THEME.primary} />
                        <Text
                          className="text-base font-extrabold"
                          style={{ color: WEB_THEME.primary }}
                        >
                          Gemini đang khảo sát & sinh kho địa điểm thực tế...
                        </Text>
                        <Text className="text-xs text-brand-textSoft text-center max-w-md px-4">
                          Đang phân tích ngân sách {new Intl.NumberFormat('vi-VN').format(budgetTotal)} đ và sở thích "{selectedPrefs.join(', ') || 'ẩm thực, trải nghiệm'}" tại {destinationCity} để gợi ý các địa điểm chất lượng cao, tọa độ chuẩn xác.
                        </Text>
                      </View>
                    ) : (
                      /* BƯỚC 4A: GỢI Ý ĐỊA ĐIỂM TỪ AI ĐỂ NGƯỜI DÙNG TỰ CHỌN VÀO GIỎ */
                      <View className="gap-5">
                        {/* Header giải thích */}
                        <View className="gap-1.5 p-4 rounded-2xl bg-brand-primary/5 border border-brand-primary/20">
                          <View className="flex-row items-center gap-2">
                            <Sparkles size={18} color={WEB_THEME.primary} />
                            <Text className="text-base font-extrabold text-brand-text">
                              Gợi ý Địa điểm từ AI cho chuyến đi {destinationCity}
                            </Text>
                          </View>
                          <Text className="text-xs text-brand-textSoft leading-relaxed">
                            AI đã phân tích {daysCount} ngày, ngân sách {new Intl.NumberFormat('vi-VN').format(budgetTotal)} đ và sở thích của bạn. Trỏ vào từng địa điểm để định vị trên bản đồ bên phải, hoặc bấm trực tiếp trên bản đồ để thêm vào giỏ!
                          </Text>
                        </View>

                        {/* Thanh chuyển Tab Segmented Control */}
                        {(() => {
                          const isDesktopLayout = windowWidth >= 1024;
                          const effectiveMode = isDesktopLayout ? collectingViewMode : (collectingViewMode === 'both' ? 'list' : collectingViewMode);
                          return (
                            <View className="flex-row items-center justify-between flex-wrap gap-2.5 p-2 bg-white rounded-2xl border border-brand-line/50 shadow-sm">
                              <View className="flex-row items-center gap-1.5 p-1 bg-brand-bgAlt rounded-xl">
                                <Pressable
                                  testID="tab-collecting-list"
                                  onPress={() => setCollectingViewMode('list')}
                                  className={`px-3 py-1.5 rounded-lg flex-row items-center gap-1.5 ${
                                    effectiveMode === 'list'
                                      ? 'bg-white shadow-sm border border-brand-line/40'
                                      : 'bg-transparent'
                                  }`}
                                >
                                  <Text style={{ fontSize: 13 }}>📋</Text>
                                  <Text
                                    className={`text-xs font-bold ${
                                      effectiveMode === 'list' ? 'text-brand-primary' : 'text-brand-textSoft'
                                    }`}
                                  >
                                    Danh sách gợi ý ({filteredPoolPlaces.length})
                                  </Text>
                                </Pressable>

                                <Pressable
                                  testID="tab-collecting-map"
                                  onPress={() => setCollectingViewMode('map')}
                                  className={`px-3 py-1.5 rounded-lg flex-row items-center gap-1.5 ${
                                    effectiveMode === 'map'
                                      ? 'bg-white shadow-sm border border-brand-line/40'
                                      : 'bg-transparent'
                                  }`}
                                >
                                  <Text style={{ fontSize: 13 }}>🗺️</Text>
                                  <Text
                                    className={`text-xs font-bold ${
                                      effectiveMode === 'map' ? 'text-brand-primary' : 'text-brand-textSoft'
                                    }`}
                                  >
                                    Bản đồ Live Map
                                  </Text>
                                </Pressable>

                                {isDesktopLayout && (
                                  <Pressable
                                    testID="tab-collecting-both"
                                    onPress={() => setCollectingViewMode('both')}
                                    className={`px-3 py-1.5 rounded-lg flex-row items-center gap-1.5 ${
                                      effectiveMode === 'both'
                                        ? 'bg-white shadow-sm border border-brand-line/40'
                                        : 'bg-transparent'
                                    }`}
                                  >
                                    <Text style={{ fontSize: 13 }}>🖥️</Text>
                                    <Text
                                      className={`text-xs font-bold ${
                                        effectiveMode === 'both' ? 'text-brand-primary' : 'text-brand-textSoft'
                                      }`}
                                    >
                                      Xem song song
                                    </Text>
                                  </Pressable>
                                )}
                              </View>

                              <View className="flex-row items-center gap-2 px-2">
                                <Text className="text-xs font-semibold text-brand-textSoft">
                                  Đã chọn: <Text className="font-extrabold text-brand-primary">{cartItems.length}</Text> địa điểm
                                </Text>
                              </View>
                            </View>
                          );
                        })()}

                        {/* Layout: Danh sách địa điểm & Bản đồ tương tác */}
                        {(() => {
                          const isDesktopLayout = windowWidth >= 1024;
                          const effectiveMode = isDesktopLayout ? collectingViewMode : (collectingViewMode === 'both' ? 'list' : collectingViewMode);
                          const showList = effectiveMode === 'list' || effectiveMode === 'both';
                          const showMap = effectiveMode === 'map' || effectiveMode === 'both';

                          return (
                            <View className="flex-col lg:flex-row gap-5 items-start w-full">
                              {/* CỘT TRÁI: BỘ LỌC + DANH SÁCH ĐỊA ĐIỂM */}
                              {showList && (
                                <View className={`w-full ${showMap ? 'lg:flex-1' : 'flex-1'} gap-3.5`}>
                                  {/* Thanh lọc danh mục & Thao tác nhanh */}
                                  <View className="flex-row flex-wrap items-center justify-between gap-2.5 p-3 bg-white rounded-2xl border border-brand-line/50">
                                    {/* Filter Tabs */}
                                    <View className="flex-row flex-wrap items-center gap-1.5">
                                      {[
                                        { id: 'all', label: 'Tất cả' },
                                        { id: 'dining', label: 'Ẩm thực 🍽️' },
                                        { id: 'cafe', label: 'Cà phê ☕' },
                                        { id: 'attraction', label: 'Tham quan 🏔️' },
                                        { id: 'hotel', label: 'Khách sạn 🏨' },
                                      ].map((tab) => (
                                        <Pressable
                                          key={tab.id}
                                          onPress={() => setPlaceCategoryFilter(tab.id)}
                                          className={`px-2.5 py-1.5 rounded-xl border ${
                                            placeCategoryFilter === tab.id
                                              ? 'bg-brand-primary border-brand-primary'
                                              : 'bg-brand-bgAlt border-brand-line/50'
                                          }`}
                                        >
                                          <Text
                                            className={`text-xs font-bold ${
                                              placeCategoryFilter === tab.id ? 'text-white' : 'text-brand-textSoft'
                                            }`}
                                          >
                                            {tab.label}
                                          </Text>
                                        </Pressable>
                                      ))}
                                    </View>

                                    {/* Action Buttons */}
                                    <View className="flex-row items-center gap-2">
                                      <Pressable
                                        onPress={() => {
                                          const addedByName = user?.user_metadata?.display_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'Tôi';
                                          const addedById = user?.id;
                                          updateCartItems((prev) => {
                                            let updated = [...prev];
                                            filteredPoolPlaces.forEach((p) => {
                                              const match = updated.find(
                                                (it) =>
                                                  it.place.id === p.id ||
                                                  (normalizePlaceKey(it.place.name) === normalizePlaceKey(p.name) && it.place.category === p.category)
                                              );
                                              if (!match) {
                                                const cost = p.estimated_cost ?? null;
                                                updated.push({
                                                  place: p,
                                                  pricing_option: 'auto',
                                                  custom_cost: cost,
                                                  day_number: 0,
                                                  order_index: updated.length + 1,
                                                  added_by_name: addedByName,
                                                  added_by_id: addedById,
                                                });
                                              }
                                            });
                                            return updated;
                                          });
                                        }}
                                        className="px-2.5 py-1.5 rounded-xl bg-brand-primary/10 border border-brand-primary/30 flex-row items-center gap-1"
                                      >
                                        <Sparkles size={12} color={WEB_THEME.primary} />
                                        <Text className="text-xs font-bold text-brand-primary">
                                          ⚡ Chọn tất cả ({filteredPoolPlaces.length})
                                        </Text>
                                      </Pressable>

                                      {cartItems.length > 0 && (
                                        <Pressable
                                          onPress={handleClearCart}
                                          className="px-2.5 py-1.5 rounded-xl bg-rose-50 border border-rose-200 flex-row items-center gap-1"
                                        >
                                          <Trash2 size={12} color="#E11D48" />
                                          <Text className="text-xs font-bold text-rose-600">Xóa giỏ ({cartItems.length})</Text>
                                        </Pressable>
                                      )}
                                    </View>
                                  </View>

                                  {/* Ô tìm kiếm */}
                                  <View className="flex-row items-center px-3.5 py-2.5 bg-white rounded-xl border border-brand-line/50 gap-2">
                                    <Text style={{ fontSize: 13 }}>🔍</Text>
                                    <TextInput
                                      value={placeSearchQuery}
                                      onChangeText={setPlaceSearchQuery}
                                      placeholder="Tìm kiếm địa điểm theo tên hoặc địa chỉ..."
                                      placeholderTextColor="#9CA3AF"
                                      className="flex-1 text-xs text-brand-text outline-none"
                                    />
                                    {placeSearchQuery ? (
                                      <Pressable onPress={() => setPlaceSearchQuery('')}>
                                        <X size={14} color="#9CA3AF" />
                                      </Pressable>
                                    ) : null}
                                  </View>

                                  {/* Danh sách địa điểm AI gợi ý */}
                                  {filteredPoolPlaces.length === 0 ? (
                                    <View className="py-14 px-6 items-center justify-center bg-white rounded-2xl border border-dashed border-brand-line/60 gap-3 w-full">
                                      <View className="w-12 h-12 rounded-2xl bg-brand-primary/10 items-center justify-center">
                                        <Sparkles size={24} color={WEB_THEME.primary} />
                                      </View>
                                      <Text className="text-sm font-extrabold text-brand-text text-center">
                                        Chưa có địa điểm gợi ý nào trong danh sách
                                      </Text>
                                      <Text className="text-xs text-brand-textSoft text-center max-w-sm">
                                        Bạn có thể nhấn nút dưới đây để AI phân tích và gợi ý kho địa điểm thực tế theo ngân sách, hoặc tự thêm địa điểm theo sở thích riêng.
                                      </Text>
                                      <View className="flex-row items-center gap-2.5 mt-2">
                                        <Pressable
                                          testID="btn-retry-pregen-empty"
                                          onPress={fetchPregenPlaces}
                                          className="px-4 py-2.5 rounded-xl bg-brand-primary active:opacity-90 flex-row items-center gap-1.5"
                                        >
                                          <Sparkles size={14} color="#FFFFFF" />
                                          <Text className="text-xs font-bold text-white">🔄 Thử lại lấy gợi ý AI</Text>
                                        </Pressable>
                                        <Pressable
                                          testID="btn-custom-place-empty"
                                          onPress={() => setShowCustomPlaceModal(true)}
                                          className="px-4 py-2.5 rounded-xl bg-brand-bgAlt border border-brand-line/60 active:opacity-80 flex-row items-center gap-1.5"
                                        >
                                          <Plus size={14} color={BRAND_COLORS.text} />
                                          <Text className="text-xs font-bold text-brand-text">+ Thêm địa điểm thủ công</Text>
                                        </Pressable>
                                      </View>
                                    </View>
                                  ) : (
                                    <View className="flex-row flex-wrap gap-3">
                                      {filteredPoolPlaces.map((place) => {
                                        const cartMatch = cartItems.find((it) =>
                                          it.place.id === place.id ||
                                          (normalizePlaceKey(it.place.name) === normalizePlaceKey(place.name) && it.place.category === place.category)
                                        );
                                        const isInCart = Boolean(cartMatch);
                                        const isHovered = hoveredPoolPlaceId === place.id;
                                        const addedByText = cartMatch?.added_by_id === user?.id
                                          ? 'Bạn'
                                          : (cartMatch?.added_by_name || 'Thành viên');
                                        const isPro = isProLocalPlace(place);

                                        return (
                                          <View
                                            key={place.id}
                                            testID={`pool-card-${place.id}`}
                                            // @ts-ignore
                                            onMouseEnter={() => {
                                              if (Platform.OS === 'web' && cartMapIframeRef.current?.contentWindow) {
                                                cartMapIframeRef.current.contentWindow.postMessage({
                                                  type: 'PAN_TO_PLACE',
                                                  placeId: place.id
                                                }, '*');
                                              }
                                            }}
                                            className={`p-3.5 rounded-2xl border bg-white flex-1 min-w-[240px] max-w-[360px] gap-2.5 shadow-sm ${
                                              isInCart
                                                ? 'border-2 border-emerald-600 bg-emerald-50/40'
                                                : isPro
                                                ? 'border-2 border-amber-400 bg-amber-50/20'
                                                : isHovered
                                                ? 'border-brand-accent bg-amber-50/30'
                                                : 'border-brand-line/50'
                                            }`}
                                          >
                                            <View className="flex-row items-start justify-between gap-2">
                                              <View className="flex-1 gap-1.5">
                                                <View className="flex-row items-center gap-1.5 flex-wrap">
                                                  <View className="px-2 py-0.5 rounded-md bg-brand-bgAlt border border-brand-line/40">
                                                    <Text className="text-[10px] font-extrabold text-brand-textSoft">
                                                      {CATEGORY_NAMES_VI[String(place.category || '').toLowerCase()] || place.category || 'Địa điểm'}
                                                    </Text>
                                                  </View>
                                                  {isPro && (
                                                    <View
                                                      testID={`place-pro-data-badge-${place.id}`}
                                                      className="px-2 py-0.5 rounded-md bg-amber-100 border border-amber-400 flex-row items-center gap-1"
                                                    >
                                                      <Crown size={11} color="#B45309" />
                                                      <Text className="text-[11px] font-extrabold text-amber-900">👑 Độc quyền Pro</Text>
                                                    </View>
                                                  )}
                                                  <Text className="text-xs font-extrabold text-emerald-700">
                                                    {formatPlacePrice(place)}
                                                  </Text>
                                                  {isInCart && (
                                                    <View className="px-1.5 py-0.5 rounded-md bg-emerald-100 border border-emerald-300">
                                                      <Text className="text-[10px] font-bold text-emerald-800">
                                                        ✓ {addedByText} đã thêm
                                                      </Text>
                                                    </View>
                                                  )}
                                                </View>
                                                <Text className="text-sm font-extrabold text-brand-text" numberOfLines={2}>
                                                  {place.name}
                                                </Text>
                                                {place.address ? (
                                                  <Text className="text-[11px] text-brand-textSoft leading-tight" numberOfLines={2}>
                                                    📍 {place.address}
                                                  </Text>
                                                ) : (
                                                  <Text className="text-[11px] text-brand-textSoft italic">
                                                    📍 {destinationCity}
                                                  </Text>
                                                )}
                                              </View>
                                            </View>

                                            <Pressable
                                              testID={`btn-toggle-cart-${place.id}`}
                                              style={Platform.OS === 'web' ? {
                                                backgroundColor: isInCart ? '#059669' : WEB_THEME.accent,
                                              } : undefined}
                                              onPress={() => handleAddToCart(place)}
                                              className={`w-full py-2.5 px-3 rounded-xl flex-row items-center justify-center gap-1.5 shadow-sm ${
                                                isInCart
                                                  ? 'bg-emerald-600 active:opacity-90'
                                                  : isPro
                                                  ? 'bg-amber-600 active:opacity-90'
                                                  : 'bg-brand-primary active:opacity-90'
                                              }`}
                                            >
                                              {isInCart ? (
                                                <>
                                                  <Check size={14} color="#FFFFFF" />
                                                  <Text className="text-xs font-bold text-white">
                                                    ✓ {addedByText} đã thêm · Bấm để bỏ
                                                  </Text>
                                                </>
                                              ) : (
                                                <>
                                                  <Plus size={14} color="#FFFFFF" />
                                                  <Text className="text-xs font-bold text-white">
                                                    {isPro ? '👑 + Thêm vào giỏ' : '+ Thêm vào giỏ'}
                                                  </Text>
                                                </>
                                              )}
                                            </Pressable>
                                          </View>
                                        );
                                      })}
                                    </View>
                                  )}
                                </View>
                              )}

                              {/* CỘT PHẢI: BẢN ĐỒ TƯƠNG TÁC GOOGLE MAPS TILES / LIVE MAP */}
                              {showMap && (
                                <View
                                  className={`w-full ${
                                    showList
                                      ? 'lg:w-[420px] min-h-[460px] lg:min-h-[580px] lg:sticky lg:top-4'
                                      : 'flex-1 min-h-[560px] lg:min-h-[640px]'
                                  } rounded-2xl overflow-hidden border border-brand-line/50 shadow-md bg-white`}
                                >
                                  <View className="p-3 bg-white border-b border-brand-line/40 flex-row items-center justify-between">
                                    <View className="flex-row items-center gap-2">
                                      <MapPin size={15} color={WEB_THEME.primary} />
                                      <Text className="text-xs font-extrabold text-brand-text">
                                        Bản đồ Gợi ý ({filteredPoolPlaces.length} điểm)
                                      </Text>
                                    </View>
                                    <View className="flex-row items-center gap-2">
                                      <Text className="text-[10px] text-brand-textSoft italic hidden sm:flex">
                                        Trỏ vào để định vị · Bấm pin để thêm
                                      </Text>
                                      {isDesktopLayout && effectiveMode === 'both' && (
                                        <Pressable
                                          testID="btn-expand-live-map"
                                          onPress={() => setCollectingViewMode('map')}
                                          className="px-2 py-1 rounded-md bg-brand-bgAlt border border-brand-line/40 flex-row items-center gap-1 active:opacity-80"
                                        >
                                          <Text className="text-[10px] font-bold text-brand-text">⛶ Mở rộng</Text>
                                        </Pressable>
                                      )}
                                      {effectiveMode === 'map' && (
                                        <Pressable
                                          testID="btn-collapse-live-map"
                                          onPress={() => setCollectingViewMode(isDesktopLayout ? 'both' : 'list')}
                                          className="px-2 py-1 rounded-md bg-brand-bgAlt border border-brand-line/40 flex-row items-center gap-1 active:opacity-80"
                                        >
                                          <Text className="text-[10px] font-bold text-brand-text">✕ Thu nhỏ</Text>
                                        </Pressable>
                                      )}
                                    </View>
                                  </View>

                                  {Platform.OS === 'web' ? (
                                    <iframe
                                      ref={cartMapIframeRef}
                                      title="Bản đồ Gợi ý"
                                      srcDoc={cartMapIframeHTML}
                                      onLoad={syncCartMapSelection}
                                      style={{
                                        width: '100%',
                                        height: isMobile ? Math.max(260, Math.min(430, windowHeight * 0.58)) : effectiveMode === 'map' ? 620 : 530,
                                        border: 'none',
                                      }}
                                    />
                                  ) : (
                                    <View style={{ padding: 16, gap: 12 }}>
                                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, backgroundColor: '#EFF6FF', borderRadius: 12, borderWidth: 1, borderColor: '#BFDBFE' }}>
                                        <MapPin size={18} color={WEB_THEME.primary} />
                                        <Text style={{ fontSize: 12, color: '#1E40AF', flex: 1, lineHeight: 18 }}>
                                          Chạm vào địa điểm bên dưới để xem vị trí trực tiếp trên ứng dụng bản đồ hoặc mở chỉ dẫn đường.
                                        </Text>
                                      </View>
                                      <ScrollView style={{ maxHeight: effectiveMode === 'map' ? 560 : 440 }} showsVerticalScrollIndicator={false}>
                                        <View style={{ gap: 8 }}>
                                          {filteredPoolPlaces.map((p) => {
                                            const inCart = cartItems.some((it) => it.place.id === p.id);
                                            const mapUrl = p.lat && p.lng
                                              ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`
                                              : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name + ' ' + (p.address || destinationCity))}`;
                                            const isPro = isProLocalPlace(p);
                                            return (
                                              <View
                                                key={`native-map-${p.id}`}
                                                style={{
                                                  padding: 12,
                                                  borderRadius: 12,
                                                  borderWidth: 1,
                                                  borderColor: inCart ? '#10B981' : isPro ? '#F59E0B' : '#E5E7EB',
                                                  backgroundColor: inCart ? '#ECFDF5' : isPro ? '#FEF3C7' : '#FFFFFF',
                                                  gap: 8,
                                                }}
                                              >
                                                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                                                  <View style={{ flex: 1, gap: 2 }}>
                                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#1F2937' }}>{p.name}</Text>
                                                      {isPro && (
                                                        <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: '#FDE68A' }}>
                                                          <Text style={{ fontSize: 10, fontWeight: '800', color: '#92400E' }}>👑 Pro</Text>
                                                        </View>
                                                      )}
                                                    </View>
                                                    {p.address ? (
                                                      <Text style={{ fontSize: 11, color: '#6B7280' }}>📍 {p.address}</Text>
                                                    ) : null}
                                                  </View>
                                                  <Pressable
                                                    onPress={() => Linking.openURL(mapUrl)}
                                                    style={{
                                                      paddingHorizontal: 8,
                                                      paddingVertical: 5,
                                                      borderRadius: 6,
                                                      backgroundColor: '#E0E7FF',
                                                    }}
                                                  >
                                                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#3730A3' }}>🗺️ Bản đồ</Text>
                                                  </Pressable>
                                                </View>
                                                <Pressable
                                                  onPress={() => handleAddToCart(p)}
                                                  style={{
                                                    paddingVertical: 8,
                                                    borderRadius: 8,
                                                    alignItems: 'center',
                                                    backgroundColor: Platform.OS === 'web'
                                                      ? (inCart ? '#10B981' : WEB_THEME.accent)
                                                      : (inCart ? '#10B981' : isPro ? '#D97706' : WEB_THEME.primary),
                                                  }}
                                                >
                                                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>
                                                    {inCart ? '✓ Đã trong giỏ (Bỏ chọn)' : isPro ? '👑 + Thêm vào giỏ' : '+ Thêm vào giỏ'}
                                                  </Text>
                                                </Pressable>
                                              </View>
                                            );
                                          })}
                                        </View>
                                      </ScrollView>
                                    </View>
                                  )}
                                </View>
                              )}
                            </View>
                          );
                        })()}

                        {/* Spacer đệm để địa điểm cuối cùng không bị che khuất */}
                        <View style={{ height: 110 }} />
                      </View>

                    )
                  ) : (
                    <View className="gap-3">
                      <Text className="font-display font-extrabold text-2xl text-brand-text">Lập lịch chuyến đi</Text>
                      <Text className="text-sm text-brand-textSoft">Dùng Pro để mở Live Map, chọn địa điểm và lập lịch.</Text>
                    </View>
                  )}
                </View>
              </Reveal>
            )}

          </View>
        </View>
      </ScrollView>

      {/* Navigation stays outside the scroll area so native taps remain reachable. */}
      {(step < 4 || !useProWorkspace) && (
        <View style={{ backgroundColor: WEB_THEME.card, borderTopWidth: 1, borderTopColor: BRAND_COLORS.line, paddingHorizontal: isMobile ? 16 : 24, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 14) }}>
          <View style={{ width: '100%', maxWidth: 576, alignSelf: 'center', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              {step > 1 ? (
                <Pressable
                  onPress={handlePrev}
                  className="flex-row items-center gap-1.5 px-4 py-2.5 rounded-lg border border-brand-line"
                  style={{ cursor: 'pointer' as any }}
                >
                  <Text className="text-xs font-bold text-brand-textSoft">Quay lại</Text>
                </Pressable>
              ) : (
                <View />
              )}

              {step < 4 ? (
                <Pressable
                  key="wizard-next"
                  testID="btn-next-step"
                  onPress={handleNext}
                  className="flex-row items-center gap-1.5 px-5 py-3 rounded-xl"
                  style={{
                    backgroundColor: WEB_THEME.accent,
                    cursor: 'pointer' as any,
                  }}
                >
                  <Text className="text-white text-sm font-bold">{step === 2 ? 'Tiếp tục tới Live Map' : 'Tiếp tục'}</Text>
                  <ArrowRight size={16} color="white" />
                </Pressable>
              ) : (
                <Pressable accessibilityRole="button" onPress={() => {
                  if (canAccessWorkspace) setUseProWorkspace(true);
                  else setShowPremiumModal(true);
                }} className="px-5 py-3 rounded-xl bg-brand-primary">
                  <Text className="text-white text-sm font-bold">{canAccessWorkspace ? 'Mở Live Map' : 'Xem gói Pro'}</Text>
                </Pressable>
              )}
            </View>
        </View>
      )}

      {/* Sticky Bottom Cart Bar (Thanh cố định ghim ở đáy màn hình, ngoài Reveal để không bị trôi) */}
      {step === 4 && useProWorkspace && cartItems.length > 0 && (
        <View
          onMoveShouldSetResponder={(e) => cartTouchStartY.current - e.nativeEvent.pageY > 20}
          onResponderRelease={(e) => {
            const deltaY = cartTouchStartY.current - e.nativeEvent.pageY;
            if (deltaY > 20) {
              setIsCartSheetOpen(true);
            }
          }}
          onTouchStart={(e) => {
            cartTouchStartY.current = e.nativeEvent.pageY;
          }}
          onTouchEnd={(e) => {
            const deltaY = cartTouchStartY.current - e.nativeEvent.pageY;
            // Nếu người dùng vuốt lên trên 20px -> mở ngay Bottom Sheet 3/4
            if (deltaY > 20) {
              setIsCartSheetOpen(true);
            }
          }}
          style={{
            position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as any,
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 9999,
            backgroundColor: '#FFFBF0',
            borderTopWidth: 1.5,
            borderTopColor: '#F5D599',
            paddingHorizontal: 16,
            paddingTop: 10,
            paddingBottom: Math.max(insets.bottom, 10),
            shadowColor: '#000',
            shadowOffset: { width: 0, height: -3 },
            shadowOpacity: 0.12,
            shadowRadius: 8,
            elevation: 10,
          }}
        >
          <View
            style={{
              maxWidth: 1200,
              width: '100%',
              alignSelf: 'center',
              flexDirection: windowWidth < 640 ? 'column' : 'row',
              alignItems: windowWidth < 640 ? 'stretch' : 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            {/* Info giỏ hàng: Bấm vào hoặc vuốt lên mở Bottom Sheet 3/4 màn hình xem lại & xóa khỏi giỏ */}
            <Pressable
              testID="btn-open-cart-bottom-sheet"
              accessibilityRole="button"
              accessibilityLabel="Xem giỏ hàng"
              onPress={() => setIsCartSheetOpen(true)}
              onTouchStart={(e) => {
                cartTouchStartY.current = e.nativeEvent.pageY;
              }}
              onTouchEnd={(e) => {
                const deltaY = cartTouchStartY.current - e.nativeEvent.pageY;
                if (deltaY > 20) {
                  setIsCartSheetOpen(true);
                }
              }}
              style={({ pressed }) => [{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                flex: 1,
                minWidth: 0,
                minHeight: 44,
                paddingVertical: 4,
                paddingHorizontal: 4,
                borderRadius: 12,
                backgroundColor: pressed ? 'rgba(217, 119, 6, 0.08)' : 'transparent',
                cursor: 'pointer' as any,
              }]}
            >
              <View
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 10,
                  backgroundColor: 'rgba(217, 119, 6, 0.15)',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <ShoppingBag size={20} color="#D97706" />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#9A5B00' }}>
                    🛒 Giỏ hàng: {cartItems.length} địa điểm
                  </Text>
                  <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: WEB_THEME.primary }}>
                      (Xem & Xóa ↑)
                    </Text>
                  </View>
                </View>
                <Text style={{ fontSize: 11, color: '#7A5210', marginTop: 1 }} numberOfLines={1}>
                  Dự tính: {formatPlaceCost(currentCartTotal)}{cartItems.some(item => item.custom_cost == null) ? ' (còn địa điểm chưa có mốc)' : ''} / Ngân sách:{' '}
                  {new Intl.NumberFormat('vi-VN').format(budgetTotal)} đ
                </Text>
              </View>
            </Pressable>

            {/* Nút Chốt danh sách hoặc Thông báo thành viên */}
            {isGroupMember ? (
              <View
                style={{
                  flexDirection: windowWidth < 640 ? 'column' : 'row',
                  alignItems: windowWidth < 640 ? 'stretch' : 'center',
                  gap: 8,
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    color: '#6B7280',
                    fontStyle: 'italic',
                    maxWidth: 320,
                    textAlign: windowWidth < 640 ? 'left' : 'right',
                  }}
                >
                  ℹ️ Bạn đang tham gia nhóm chọn giỏ hàng. Trưởng nhóm sẽ chốt danh sách và mở lịch cho cả nhóm.
                </Text>
                <View
                  testID="btn-open-calendar-member-disabled"
                  style={{
                    paddingVertical: 12,
                    paddingHorizontal: 16,
                    borderRadius: 12,
                    backgroundColor: '#E5E7EB',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    opacity: 0.8,
                  }}
                >
                  <Clock size={16} color="#6B7280" />
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#6B7280' }}>
                    ⏳ Chờ trưởng nhóm chốt danh sách ({cartItems.length} địa điểm)
                  </Text>
                </View>
              </View>
            ) : (
              <Pressable
                testID="btn-open-calendar-from-cart"
                accessibilityRole="button"
                disabled={cartItems.length === 0}
                onPress={() => void createTripFromSelectedPlaces()}
                style={{
                  backgroundColor: cartItems.length === 0 ? '#CBD5E1' : WEB_THEME.primary,
                  paddingVertical: 12,
                  minHeight: 44,
                  paddingHorizontal: 18,
                  borderRadius: 12,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  shadowColor: '#000',
                  shadowOffset: { width: 0, height: 2 },
                  shadowOpacity: 0.1,
                  shadowRadius: 4,
                  elevation: 2,
                  cursor: (cartItems.length === 0 ? 'not-allowed' : 'pointer') as any,
                }}
              >
                <Calendar size={16} color="#FFFFFF" />
                <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF', textAlign: 'center' }}>
                  🚀 Tạo chuyến & mở lịch ({cartItems.length} điểm) →
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      )}

      {/* Bottom Sheet xem lại & quản lý giỏ hàng (Chiếm 3/4 màn hình - 75% height) */}
      <Modal
        visible={isCartSheetOpen && cartItems.length > 0}
        transparent
        animationType="slide"
        onRequestClose={() => setIsCartSheetOpen(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(0, 0, 0, 0.45)',
            justifyContent: 'flex-end',
          }}
        >
          {/* Backdrop dismiss */}
          <Pressable
            style={{ flex: 1 }}
            onPress={() => setIsCartSheetOpen(false)}
          />

          {/* Sheet container: chiếm 3/4 màn hình (75% height) */}
          <View
            style={{
              height: '75%',
              backgroundColor: WEB_THEME.card,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              paddingTop: 12,
              paddingHorizontal: 16,
              paddingBottom: Math.max(16, insets.bottom),
              shadowColor: '#000',
              shadowOffset: { width: 0, height: -4 },
              shadowOpacity: 0.15,
              shadowRadius: 12,
              elevation: 20,
            }}
          >
            {/* Thanh gạt nhỏ ở đỉnh */}
            <View
              style={{
                width: 44,
                height: 5,
                borderRadius: 2.5,
                backgroundColor: '#CBD5E1',
                alignSelf: 'center',
                marginBottom: 12,
              }}
            />

            {/* Header Sheet */}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 12,
                borderBottomWidth: 1,
                borderBottomColor: '#F1F5F9',
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <ShoppingBag size={20} color={WEB_THEME.primary} />
                <Text style={{ fontSize: 16, fontWeight: '800', color: '#0F172A' }}>
                  Giỏ hàng của bạn ({cartItems.length} địa điểm)
                </Text>
              </View>
              <Pressable
                onPress={() => setIsCartSheetOpen(false)}
                style={{
                  padding: 6,
                  borderRadius: 20,
                  backgroundColor: '#F1F5F9',
                }}
              >
                <X size={18} color="#64748B" />
              </Pressable>
            </View>

            {/* Danh sách địa điểm trong giỏ */}
            <ScrollView
              style={{ flex: 1, marginVertical: 10 }}
              contentContainerStyle={{ gap: 10, paddingBottom: 16 }}
              showsVerticalScrollIndicator={true}
            >
              {cartItems.map((item, idx) => {
                const place = item.place;
                const isHotel = ['hotel', 'accommodation', 'homestay', 'resort'].includes(String(place.category || '').toLowerCase());
                const hotelItems = cartItems.filter(it =>
                  ['hotel', 'accommodation', 'homestay', 'resort'].includes(String(it.place.category || '').toLowerCase())
                );
                const nights = isHotel ? (item.nights || (hotelItems.length === 1 ? Math.max(1, nightsCount) : 1)) : 1;
                const itemTotalCost = item.custom_cost == null ? null : item.custom_cost * nights;

                return (
                  <View
                    key={`cart-sheet-item-${place.id}-${idx}`}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      backgroundColor: '#F8FAFC',
                      padding: 12,
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      gap: 12,
                    }}
                  >
                    {/* Ảnh đại diện / Icon */}
                    {place.image_url ? (
                      <Image
                        source={{ uri: place.image_url }}
                        style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: '#E2E8F0' }}
                        resizeMode="cover"
                      />
                    ) : (
                      <View
                        style={{
                          width: 56,
                          height: 56,
                          borderRadius: 10,
                          backgroundColor: '#EFF6FF',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <MapPin size={24} color={WEB_THEME.primary} />
                      </View>
                    )}

                    {/* Chi tiết địa điểm */}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontSize: 13.5, fontWeight: '700', color: '#0F172A' }}>
                        {place.name}
                      </Text>
                      {place.address ? (
                        <Text numberOfLines={1} style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                          📍 {place.address}
                        </Text>
                      ) : null}
                      <Text style={{ fontSize: 12, fontWeight: '700', color: WEB_THEME.primary, marginTop: 4 }}>
                        💰 {itemTotalCost == null ? formatPlacePrice(place) : formatPlaceCost(itemTotalCost)}
                        {isHotel && nights > 1 ? ` (${nights} đêm)` : ''}
                      </Text>
                    </View>

                    {/* Nút Xóa khỏi giỏ hàng màu đỏ nổi bật */}
                    <Pressable
                      testID={`btn-remove-from-cart-sheet-${place.id}`}
                      onPress={() => {
                        handleRemoveFromCart(place.id);
                        if (cartItems.length <= 1) {
                          setIsCartSheetOpen(false);
                        }
                      }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderRadius: 8,
                        backgroundColor: '#FEE2E2',
                        borderWidth: 1,
                        borderColor: '#FECACA',
                      }}
                    >
                      <Trash2 size={14} color="#EF4444" />
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#DC2626' }}>
                        Xóa
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>

            {/* Footer Bottom Sheet: Tóm tắt ngân sách & Nút chốt danh sách */}
            <View
              style={{
                borderTopWidth: 1,
                borderTopColor: '#F1F5F9',
                paddingTop: 12,
                gap: 10,
              }}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 13, color: '#64748B', fontWeight: '600' }}>
                  Tổng dự tính giỏ hàng:
                </Text>
                <Text style={{ fontSize: 15, fontWeight: '800', color: WEB_THEME.primary }}>
                  {new Intl.NumberFormat('vi-VN').format(currentCartTotal)} đ
                </Text>
              </View>

              {isGroupMember ? (
                <View
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    backgroundColor: '#F1F5F9',
                    alignItems: 'center',
                  }}
                >
                  <Text style={{ fontSize: 11.5, color: '#64748B', fontStyle: 'italic', textAlign: 'center' }}>
                    ℹ️ Bạn đang tham gia nhóm. Trưởng nhóm sẽ mở lịch cho cả nhóm.
                  </Text>
                </View>
              ) : (
                <>
                  <Pressable accessibilityRole="button" testID="btn-generate-from-cart"
                    onPress={() => {
                      setIsCartSheetOpen(false);
                      void createTripFromSelectedPlaces('ai_auto');
                    }}
                    className="rounded-xl border border-brand-line bg-brand-surface px-4 py-3">
                    <Text className="text-center text-sm font-bold text-brand-primary">AI xếp lịch</Text>
                  </Pressable>
                  <Pressable
                    testID="btn-confirm-cart-from-sheet"
                    onPress={() => {
                      setIsCartSheetOpen(false);
                      void createTripFromSelectedPlaces();
                    }}
                    style={{
                      backgroundColor: WEB_THEME.primary,
                      paddingVertical: 13,
                      paddingHorizontal: 16,
                      borderRadius: 14,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      shadowColor: '#000',
                      shadowOffset: { width: 0, height: 2 },
                      shadowOpacity: 0.15,
                      shadowRadius: 4,
                      elevation: 3,
                    }}
                  >
                    <Calendar size={16} color="#FFFFFF" />
                    <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#FFFFFF' }}>
                      🚀 Tạo chuyến & mở lịch ({cartItems.length} điểm) →
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* Premium Upgrade Modal */}
      <PremiumModal
        visible={showPremiumModal}
        onClose={() => setShowPremiumModal(false)}
        onActivated={() => {
          setShowPremiumModal(false);
          refetchStatus();
        }}
        onSuccess={() => {
          setShowPremiumModal(false);
          refetchStatus();
        }}
      />

      {/* Modal Mời bạn bè cùng chọn giỏ hàng qua Supabase Realtime */}
      <Modal
        visible={showGroupModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowGroupModal(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ width: '100%', maxWidth: 500, backgroundColor: WEB_THEME.card, borderRadius: 24, padding: 24, gap: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.25, shadowRadius: 20, elevation: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: 'rgba(15, 76, 92,0.12)', alignItems: 'center', justifyContent: 'center' }}>
                  <Users size={20} color={WEB_THEME.primary} />
                </View>
                <View>
                  <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 16, color: '#1B2420' }}>
                    Mời bạn bè cùng chọn địa điểm
                  </Text>
                  <Text style={{ fontSize: 11, color: '#6E7B70' }}>
                    Đồng bộ giỏ hàng theo thời gian thực (Realtime)
                  </Text>
                </View>
              </View>
              <Pressable
                onPress={() => setShowGroupModal(false)}
                style={{ padding: 6, borderRadius: 999, backgroundColor: '#F3ECDC' }}
              >
                <X size={18} color="#6E7B70" />
              </Pressable>
            </View>

            <View style={{ backgroundColor: '#F7F4EA', padding: 14, borderRadius: 16, gap: 8 }}>
              <Text style={{ fontSize: 12, color: '#3F4F45', lineHeight: 18 }}>
                👥 Bất kỳ ai có đường link dưới đây đều có thể tham gia vào phòng chọn giỏ hàng này. Mọi thao tác thêm/bớt địa điểm sẽ tức thì hiển thị trên màn hình của nhau!
              </Text>
              {draftShareToken ? (
                <>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: WEB_THEME.card, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: '#E5DFD3' }}>
                    <LinkIcon size={14} color="#6E7B70" />
                    <Text testID="draft-invite-link" numberOfLines={1} style={{ flex: 1, fontSize: 12, color: '#1B2420' }}>
                      {`${getBaseUrl()}/chuyen-di/moi?draft_id=${draftTripId}&token=${draftShareToken}`}
                    </Text>
                  </View>

                  <Pressable
                    onPress={async () => {
                      const shareUrl = `${getBaseUrl()}/chuyen-di/moi?draft_id=${draftTripId}&token=${draftShareToken}`;
                      try {
                        if (typeof navigator !== 'undefined' && navigator.clipboard) {
                          await navigator.clipboard.writeText(shareUrl);
                          setCopiedLink(true);
                          setTimeout(() => setCopiedLink(false), 2500);
                        }
                      } catch (e) {}
                    }}
                    style={{ paddingVertical: 11, backgroundColor: copiedLink ? '#059669' : WEB_THEME.primary, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}
                  >
                    {copiedLink ? <Check size={15} color="#FFFFFF" /> : <Copy size={15} color="#FFFFFF" />}
                    <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                      {copiedLink ? 'Đã sao chép link mời!' : 'Sao chép link gửi bạn bè'}
                    </Text>
                  </Pressable>
                </>
              ) : isCreatingInvite ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 10 }}>
                  <ActivityIndicator size="small" color={WEB_THEME.primary} />
                  <Text style={{ fontSize: 12, color: '#6E7B70' }}>Đang tạo link mời...</Text>
                </View>
              ) : (
                <View style={{ gap: 8 }}>
                  <Text testID="draft-invite-error" style={{ fontSize: 12, color: '#DC2626', lineHeight: 18 }}>
                    {inviteError || (isGroupDraftOwner ? 'Chưa có link mời cho nhóm này.' : 'Chỉ trưởng nhóm mới tạo được link mời.')}
                  </Text>
                  {isGroupDraftOwner && draftTripId && (
                    <Pressable
                      testID="btn-retry-draft-invite"
                      onPress={() => createDraftInvite(draftTripId)}
                      style={{ paddingVertical: 11, backgroundColor: WEB_THEME.primary, borderRadius: 12, alignItems: 'center', justifyContent: 'center' }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Thử lại tạo link mời</Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>

            {/* Thành viên đang online trong phòng chọn chung */}
            {draftTripId && onlineMembers.length > 0 && (
              <View testID="draft-online-members-modal" style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1B2420' }}>
                  {`🟢 Đang online (${onlineMembers.length})`}
                </Text>
                <Text style={{ fontSize: 12, color: '#3F4F45', lineHeight: 18 }}>{onlineMemberNames}</Text>
              </View>
            )}

            {/* QR Code preview */}
            {draftTripId && draftShareToken && (
              <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 8, gap: 6 }}>
                <Image
                  source={{
                    uri: `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(
                      `${getBaseUrl()}/chuyen-di/moi?draft_id=${draftTripId}&token=${draftShareToken}`
                    )}`,
                  }}
                  style={{ width: 130, height: 130, borderRadius: 12 }}
                  resizeMode="contain"
                />
                <Text style={{ fontSize: 11, color: '#6E7B70' }}>Quét mã QR để cùng chọn giỏ hàng trên điện thoại</Text>
              </View>
            )}

            <Pressable
              onPress={() => setShowGroupModal(false)}
              style={{ paddingVertical: 11, borderRadius: 12, backgroundColor: '#F3ECDC', alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#1B2420' }}>Hoàn tất</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Modal Tự thêm địa điểm mới vào giỏ hàng */}
      <Modal
        visible={showCustomPlaceModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowCustomPlaceModal(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ width: '100%', maxWidth: 460, backgroundColor: WEB_THEME.card, borderRadius: 24, padding: 24, gap: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.25, shadowRadius: 20, elevation: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: 'rgba(226,112,58,0.12)', alignItems: 'center', justifyContent: 'center' }}>
                  <Plus size={20} color={WEB_THEME.accent} />
                </View>
                <View>
                  <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 16, color: '#1B2420' }}>
                    Thêm địa điểm tùy chọn
                  </Text>
                  <Text style={{ fontSize: 11, color: '#6E7B70' }}>
                    Tự nhập quán ăn, khách sạn hoặc điểm yêu thích
                  </Text>
                </View>
              </View>
              <Pressable
                onPress={() => setShowCustomPlaceModal(false)}
                style={{ padding: 6, borderRadius: 999, backgroundColor: '#F3ECDC' }}
              >
                <X size={18} color="#6E7B70" />
              </Pressable>
            </View>

            <View style={{ gap: 12 }}>
              {/* Google Maps Link Helper */}
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1B2420' }}>
                  Link Google Maps (Tùy chọn - Dán link để tự nhận diện vị trí)
                </Text>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <TextInput
                    value={customPlaceGmapsUrl}
                    onChangeText={(val) => {
                      setCustomPlaceGmapsUrl(val);
                      if (val.includes('maps.app.goo.gl') || val.includes('google.com/maps')) {
                        handleResolveGmaps(val);
                      }
                    }}
                    placeholder="https://maps.app.goo.gl/... hoặc google.com/maps..."
                    placeholderTextColor="#9CA3AF"
                    style={{ flex: 1, borderWidth: 1, borderColor: gmapsResolveSuccess ? '#059669' : '#E5DFD3', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 12, color: '#1B2420' }}
                  />
                  <Pressable
                    onPress={() => handleResolveGmaps()}
                    disabled={isResolvingGmaps || !customPlaceGmapsUrl.trim()}
                    style={{ backgroundColor: WEB_THEME.primary, paddingHorizontal: 12, borderRadius: 12, justifyContent: 'center', alignItems: 'center', opacity: (isResolvingGmaps || !customPlaceGmapsUrl.trim()) ? 0.6 : 1 }}
                  >
                    <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '700' }}>
                      {isResolvingGmaps ? 'Đang đọc...' : '⚡ Lấy vị trí'}
                    </Text>
                  </Pressable>
                </View>
                {gmapsResolveSuccess && (
                  <Text style={{ fontSize: 11, color: '#059669', fontWeight: '700' }}>
                    ✓ Đã nhận diện vị trí và tọa độ chuẩn xác từ Google Maps
                  </Text>
                )}
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1B2420' }}>Tên địa điểm *</Text>
                <TextInput
                  value={customPlaceTitle}
                  onChangeText={setCustomPlaceTitle}
                  placeholder="VD: Quán Bánh mì Phượng, Khách sạn Mường Thanh..."
                  placeholderTextColor="#9CA3AF"
                  style={{ borderWidth: 1, borderColor: '#E5DFD3', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: '#1B2420' }}
                />
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1B2420' }}>Phân loại</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {[
                    { id: 'dining', label: 'Ẩm thực 🍽️' },
                    { id: 'cafe', label: 'Cà phê ☕' },
                    { id: 'hotel', label: 'Khách sạn 🏨' },
                    { id: 'attraction', label: 'Tham quan 🏔️' },
                    { id: 'other', label: 'Khác 📍' },
                  ].map((cat) => (
                    <Pressable
                      key={cat.id}
                      onPress={() => setCustomPlaceCategory(cat.id as any)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 10,
                        backgroundColor: customPlaceCategory === cat.id ? WEB_THEME.primary : '#F7F4EA',
                        borderWidth: 1,
                        borderColor: customPlaceCategory === cat.id ? WEB_THEME.primary : '#E5DFD3',
                      }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '700', color: customPlaceCategory === cat.id ? '#FFFFFF' : '#3F4F45' }}>
                        {cat.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1B2420' }}>Chi phí ước tính (VNĐ)</Text>
                <TextInput
                  value={customPlaceCost}
                  onChangeText={setCustomPlaceCost}
                  keyboardType="numeric"
                  placeholder="VD: 50000"
                  placeholderTextColor="#9CA3AF"
                  style={{ borderWidth: 1, borderColor: '#E5DFD3', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: '#1B2420' }}
                />
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1B2420' }}>Địa chỉ / Khu vực</Text>
                <TextInput
                  value={customPlaceAddress}
                  onChangeText={setCustomPlaceAddress}
                  placeholder={`VD: Trung tâm TP ${destinationCity}...`}
                  placeholderTextColor="#9CA3AF"
                  style={{ borderWidth: 1, borderColor: '#E5DFD3', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: '#1B2420' }}
                />
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
              <Pressable
                onPress={() => setShowCustomPlaceModal(false)}
                style={{ flex: 1, paddingVertical: 12, borderRadius: 12, backgroundColor: '#F3ECDC', alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#1B2420' }}>Hủy</Text>
              </Pressable>
              <Pressable
                testID="btn-confirm-add-custom-place"
                onPress={handleAddNewCustomPlace}
                disabled={!customPlaceTitle.trim()}
                style={{
                  flex: 1,
                  paddingVertical: 12,
                  borderRadius: 12,
                  backgroundColor: !customPlaceTitle.trim()
                    ? '#D1D5DB'
                    : WEB_THEME.accent,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>+ Thêm vào giỏ</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Chọn Thành Phố trên Native Mobile */}


      {/* Floating group sync notification toast */}
      {groupToastMsg && (
        <View
          style={{
            position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as any,
            top: 24,
            left: 20,
            right: 20,
            maxWidth: 520,
            alignSelf: 'center',
            zIndex: 99999,
            backgroundColor: '#064E3B',
            borderRadius: 16,
            paddingHorizontal: 20,
            paddingVertical: 14,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: 4 },
            shadowOpacity: 0.25,
            shadowRadius: 10,
            elevation: 10,
          }}
        >
          <Sparkles size={20} color="#34D399" />
          <Text style={{ flex: 1, color: '#FFFFFF', fontSize: 14, fontWeight: '700' }}>
            {groupToastMsg}
          </Text>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

