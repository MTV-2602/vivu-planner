import { formatPlaceCost, formatPlacePrice } from '../map/PlacePopup';
import ConfirmModal from '../ConfirmModal';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { View, Text, Pressable, Platform, ScrollView, TextInput, useWindowDimensions, Linking, KeyboardAvoidingView, Modal } from 'react-native';

// Trên Native mobile, react-dom không tồn tại. Chỉ import ReactDOM động khi chạy trên nền web.
let ReactDOM: any = null;
if (Platform.OS === 'web') {
  try {
    ReactDOM = require('react-dom');
  } catch (e) {
    // ignore
  }
}

// Thư viện WebView cho Mobile Native (Android APK / iOS) để hiển thị bản đồ Leaflet
let WebView: any = null;
if (Platform.OS !== 'web') {
  try {
    WebView = require('react-native-webview').WebView;
  } catch (e) {
    console.warn('Cannot load react-native-webview on this platform:', e);
  }
}
import {
  Calendar,
  ChevronDown,
  Clock,
  MapPin,
  GripVertical,
  Plus,
  Trash2,
  DollarSign,
  Ellipsis,
  TrendingUp,
  AlertTriangle,
  Sparkles,
  ShoppingBag,
  X,
  Car,
  Check,
  RotateCcw,
  CornerUpLeft,
  ExternalLink,
  Crown,
  Lock
} from 'lucide-react-native';
import { BRAND_COLORS } from '../../constants';
import { api } from '../../lib/api';
import { WEB_THEME } from '../../lib/webAppearance';
import { useRealtimeChannel, tripTopic } from '../../lib/realtime';
import { formatCalendarTime, MINUTES_PER_DAY, parseCalendarTime } from '../../lib/calendarTime';
import { getCityCenterCoords } from '../map/CuratedMap';
import { getCuratedPlacesForCity } from '../../constants/curatedPlaces';
import CalendarDragHandle from './CalendarDragHandle';

export interface CalendarEventItem {
  id: string;
  placeId: string;
  title: string;
  category: 'dining' | 'accommodation' | 'attraction' | 'rental' | 'cafe' | 'transport' | string;
  address?: string;
  lat?: number;
  lng?: number;
  cost: number | null;
  dayNumber: number;
  startHour: number; // 0..23
  startMinute: number; // 0..59
  durationMinutes: number; // 60, 90...
  notes?: string;
  partner_id?: string;
  is_partner?: boolean;
  is_pro_partner?: boolean;
  pro_badge?: string;
  i18n?: Record<string, any>;
  location_verified?: boolean;
  coordinate_source?: string;
  opening_hours?: string;
  original_price?: number | string | null;
}

export interface StandbyPlaceItem {
  id: string;
  name: string;
  category: string;
  address?: string;
  lat?: number;
  lng?: number;
  cost: number | null;
  suggestedDuration?: number;
  partner_id?: string;
  is_partner?: boolean;
  is_pro_partner?: boolean;
  pro_badge?: string;
  i18n?: Record<string, any>;
  location_verified?: boolean;
  coordinate_source?: string;
  opening_hours?: string;
  original_price?: number | string | null;
}

export interface ExpenseLogEditHistoryEntry {
  editedAt: string;
  previousAmount?: number;
  previousNote?: string;
  previousPlaceName?: string;
}

export interface ExpenseLogItem {
  id: string;
  timestamp: string;
  dayNumber: number;
  placeId?: string;
  placeName: string;
  category: 'dining' | 'cafe' | 'hotel' | 'attraction' | 'other';
  categoryLabel: string;
  amount: number;
  note: string;
  editHistory?: ExpenseLogEditHistoryEntry[];
  isPendingLocal?: boolean;
  isEdited?: boolean;
}

export function autoClassifyCategory(category?: string, name?: string): {
  key: 'dining' | 'cafe' | 'hotel' | 'attraction' | 'other';
  label: string;
  emoji: string;
} {
  const c = ((category || '') + ' ' + (name || '')).toLowerCase();
  if (
    c.includes('cafe') ||
    c.includes('cà phê') ||
    c.includes('coffee') ||
    c.includes('cf') ||
    c.includes('trà') ||
    c.includes('tea') ||
    c.includes('milktea') ||
    c.includes('trà sữa')
  ) {
    return { key: 'cafe', label: 'Cà phê', emoji: '☕' };
  }
  if (
    c.includes('dining') ||
    c.includes('ăn') ||
    c.includes('food') ||
    c.includes('nhà hàng') ||
    c.includes('quán ăn') ||
    c.includes('phở') ||
    c.includes('bún') ||
    c.includes('chả') ||
    c.includes('lẩu') ||
    c.includes('nướng') ||
    c.includes('bánh') ||
    c.includes('cơm') ||
    c.includes('bữa') ||
    c.includes('ẩm thực') ||
    c.includes('hải sản')
  ) {
    return { key: 'dining', label: 'Ăn uống', emoji: '🍽️' };
  }
  if (
    c.includes('hotel') ||
    c.includes('accommodation') ||
    c.includes('khách sạn') ||
    c.includes('nghỉ') ||
    c.includes('homestay') ||
    c.includes('resort') ||
    c.includes('hostel') ||
    c.includes('dorm') ||
    c.includes('phòng')
  ) {
    return { key: 'hotel', label: 'Nghỉ ngơi', emoji: '🛏️' };
  }
  if (
    c.includes('attraction') ||
    c.includes('experience') ||
    c.includes('chơi') ||
    c.includes('tham quan') ||
    c.includes('vé') ||
    c.includes('tour') ||
    c.includes('di tích') ||
    c.includes('bảo tàng') ||
    c.includes('vui chơi') ||
    c.includes('công viên') ||
    c.includes('phố đi bộ') ||
    c.includes('biển') ||
    c.includes('hồ') ||
    c.includes('cáp treo')
  ) {
    return { key: 'attraction', label: 'Vui chơi', emoji: '🎡' };
  }
  return { key: 'other', label: 'Khác', emoji: '📦' };
}

export const catLabelsMap: Record<string, string> = {
  dining: 'Ăn uống',
  cafe: 'Cà phê',
  hotel: 'Nghỉ ngơi',
  attraction: 'Vui chơi',
};

export function parseCurrencyInput(val: string): number {
  if (!val) return 0;
  const s = val.trim().toLowerCase();
  if (s.endsWith('k')) {
    const raw = parseFloat(s.replace('k', '').replace(/,/g, '.'));
    return isNaN(raw) ? 0 : Math.round(raw * 1000);
  }
  if (s.endsWith('tr') || s.endsWith('m') || s.endsWith('triệu')) {
    const raw = parseFloat(s.replace(/tr|m|triệu/g, '').replace(/,/g, '.'));
    return isNaN(raw) ? 0 : Math.round(raw * 1000000);
  }
  const digits = s.replace(/\D/g, '');
  return parseInt(digits, 10) || 0;
}

export function normalizeExpenseLogItem(raw: any): ExpenseLogItem {
  if (!raw) return raw;
  const category = (raw.category as 'dining' | 'cafe' | 'hotel' | 'attraction' | 'other') || 'other';
  const editHistory = raw.editHistory || (raw.updated_at ? [{ editedAt: raw.updated_at }] : undefined);
  const isEdited = Boolean(raw.isEdited || raw.updated_at || (editHistory && editHistory.length > 0));

  return {
    id: String(raw.id),
    dayNumber: Number(raw.dayNumber ?? raw.day_number ?? 1),
    placeName: raw.placeName || raw.place_name || 'Chi phí',
    placeId: raw.placeId || raw.place_id || undefined,
    category,
    categoryLabel: raw.categoryLabel || catLabelsMap[raw.category] || 'Chi tiêu',
    timestamp: raw.timestamp || (raw.created_at ? new Date(raw.created_at).toLocaleString('vi-VN') : new Date().toLocaleString('vi-VN')),
    amount: Number(raw.amount) || 0,
    note: raw.note || '',
    editHistory,
    isEdited,
    isPendingLocal: raw.isPendingLocal,
  };
}

export type CalendarDeltaAction =
  | {
      type: 'move_event';
      eventId: string;
      placeId?: string;
      dayNumber: number;
      startHour: number;
      startMinute: number;
      durationMinutes?: number;
      updated_by?: string;
      timestamp: number;
    }
  | {
      type: 'assign_standby';
      event: CalendarEventItem;
      placeId: string;
      updated_by?: string;
      timestamp: number;
    }
  | {
      type: 'return_standby';
      eventId: string;
      placeId?: string;
      standbyItem: StandbyPlaceItem;
      updated_by?: string;
      timestamp: number;
    }
  | {
      type: 'delete_event';
      eventId: string;
      placeId?: string;
      updated_by?: string;
      timestamp: number;
    };

export type RouteMapViewport = { lat: number; lng: number; zoom: number };
export type CalendarSlot = { day: number; minute: number };

const BUDGET_CATEGORIES = [
  ['dining', 'Ăn uống'],
  ['cafe', 'Cà phê'],
  ['hotel', 'Lưu trú'],
  ['attraction', 'Vui chơi'],
  ['other', 'Di chuyển & khác'],
] as const;

const PLANNED_BUDGET_FIELDS = [['total', 'Tổng dự định'], ...BUDGET_CATEGORIES] as const;

type PlannedBudgetField = (typeof PLANNED_BUDGET_FIELDS)[number][0];
type PlannedDayBudget = Partial<Record<PlannedBudgetField, number>>;

export interface GoogleCalendarWorkspaceProps {
  cityName: string;
  totalBudget?: number;
  budgetBreakdown?: {
    planned_by_day?: Record<number, PlannedDayBudget>;
    expense_logs?: any[];
  };
  onTripDataChanged?: () => Promise<unknown>;
  daysCount?: number;
  calendarDayIds?: Record<number, string>;
  calendarSaving?: boolean;
  initialEvents?: CalendarEventItem[];
  standbyPlaces?: StandbyPlaceItem[];
  onEventsChange?: (events: CalendarEventItem[]) => void;
  onStandbyChange?: (standby: StandbyPlaceItem[]) => void;
  readOnly?: boolean;
  isDetailPage?: boolean;
  showRouteMap?: boolean;
  onToggleRouteMap?: () => void;
  showTimeline?: boolean;
  onToggleTimeline?: () => void;
  showTripActions?: boolean;
  onToggleTripActions?: () => void;
  tripActions?: React.ReactNode;
  routeMapViewports?: React.RefObject<Record<string, RouteMapViewport>>;
  isUserPro?: boolean;
  tripId?: string;
  creationMode?: string;
  onUpgradePro?: () => void;
  onOpenManualAdd?: (slot: CalendarSlot) => void;
  onOpenAiAssistant?: () => void;
  travelerCount?: number;
  isOwner?: boolean;
  canEditBudget?: boolean;
  onlineMembers?: any[];
  onUserAction?: (actionLabel: string, actionType: string, itemTitle?: string, itemId?: string) => void;
  externalPatch?: CalendarEventItem[];
  patchTimestamp?: number;
  lockedItems?: Record<string, string>;
  onBackToCollecting?: (slot?: CalendarSlot) => void;
  onEventDelta?: (delta: CalendarDeltaAction) => void;
  onTouchDragChange?: (dragging: boolean) => void;
  externalDelta?: CalendarDeltaAction | null;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const PIXELS_PER_MINUTE = 1.6;
const TIMELINE_GUTTER = 52;
const BUDGET_VIEWS = [
  { key: 'planned', label: 'Dự định' },
  { key: 'spent', label: 'Đã chi' },
  { key: 'remaining', label: 'Còn lại sau chi' },
] as const;
const CALENDAR_TEXT_SIZES = [
  { label: 'Gọn', offset: 0 },
  { label: 'Vừa', offset: 1 },
  { label: 'Lớn', offset: 3 },
];

function eventStart(event: CalendarEventItem) {
  return event.startHour * 60 + event.startMinute;
}

function latestStart(duration: number) {
  return Math.max(0, MINUTES_PER_DAY - Math.max(1, duration));
}

function layoutTimeline(events: CalendarEventItem[], firstMinute: number, lastMinute: number) {
  const tiles = events.flatMap((event) => {
    const start = Math.max(firstMinute, eventStart(event));
    const end = Math.min(lastMinute, eventStart(event) + event.durationMinutes);
    return start < end ? [{ event, start, end, lane: 0, laneCount: 1 }] : [];
  });

  const laneEnds: number[] = [];
  let groupStart = 0;
  let groupEnd = firstMinute;
  for (const [index, tile] of tiles.entries()) {
    if (tile.start >= groupEnd && laneEnds.length) {
      for (const grouped of tiles.slice(groupStart, index)) grouped.laneCount = laneEnds.length;
      laneEnds.length = 0;
      groupStart = index;
    }
    const freeLane = laneEnds.findIndex((end) => end <= tile.start);
    tile.lane = freeLane === -1 ? laneEnds.length : freeLane;
    laneEnds[tile.lane] = tile.end;
    groupEnd = Math.max(groupEnd, tile.end);
  }
  for (const grouped of tiles.slice(groupStart)) grouped.laneCount = laneEnds.length;
  return tiles;
}

const CATEGORY_COLORS: Record<string, { bg: string; border: string; text: string; lightBg: string; emoji: string }> = {
  dining: { bg: '#E6F4EA', border: '#137333', text: '#137333', lightBg: '#CEEAD6', emoji: '🍽️' },
  accommodation: { bg: '#F3E8FD', border: '#8430CE', text: '#8430CE', lightBg: '#E9D2FD', emoji: '🏨' },
  hotel: { bg: '#F3E8FD', border: '#8430CE', text: '#8430CE', lightBg: '#E9D2FD', emoji: '🏨' },
  attraction: { bg: '#E8F0FE', border: '#1A73E8', text: '#1A73E8', lightBg: '#D2E3FC', emoji: '🏔️' },
  cafe: { bg: '#FEF7E0', border: '#B06000', text: '#B06000', lightBg: '#FEEFC3', emoji: '☕' },
  rental: { bg: '#FCE8E6', border: '#C5221F', text: '#C5221F', lightBg: '#FAD2CF', emoji: '🛵' },
  transport: { bg: '#F1F3F4', border: '#5F6368', text: '#3C4043', lightBg: '#E8EAED', emoji: '🚌' },
  default: { bg: '#E8F0FE', border: '#1A73E8', text: '#1A73E8', lightBg: '#D2E3FC', emoji: '📍' },
};

const CATEGORY_NAMES_VI: Record<string, string> = {
  dining: 'Ăn uống',
  cafe: 'Cà phê',
  hotel: 'Nghỉ ngơi',
  accommodation: 'Nghỉ ngơi',
  attraction: 'Vui chơi',
  rental: 'Thuê xe',
  transport: 'Di chuyển',
  other: 'Khác',
  default: 'Địa điểm',
};

export default function GoogleCalendarWorkspace({
  cityName = 'Hà Nội',
  totalBudget = 5000000,
  budgetBreakdown,
  onTripDataChanged,
  daysCount: propDaysCount = 3,
  calendarDayIds,
  calendarSaving = false,
  initialEvents,
  standbyPlaces: propStandbyPlaces,
  onEventsChange,
  onStandbyChange,
  readOnly = false,
  isDetailPage = false,
  showRouteMap = true,
  onToggleRouteMap,
  showTimeline = true,
  onToggleTimeline,
  showTripActions = true,
  onToggleTripActions,
  tripActions,
  routeMapViewports,
  isUserPro = true,
  tripId,
  creationMode = 'manual',
  onUpgradePro,
  onOpenManualAdd,
  onOpenAiAssistant,
  travelerCount = 1,
  isOwner = true,
  canEditBudget = true,
  onlineMembers = [],
  onUserAction,
  externalPatch,
  patchTimestamp,
  lockedItems,
  onBackToCollecting,
  onEventDelta,
  onTouchDragChange,
  externalDelta,
}: GoogleCalendarWorkspaceProps) {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isDesktop = Platform.OS === 'web' && windowWidth >= 960;
  const expandDetailMap = isDetailPage && isDesktop;

  const [activeDay, setActiveDay] = useState(1);
  const mapFrameRef = useRef<HTMLIFrameElement>(null);
  const localMapViewports = useRef<Record<string, RouteMapViewport>>({});
  const mapViewports = routeMapViewports ?? localMapViewports;
  const mapViewKey = `${tripId ?? cityName}:${activeDay}`;
  const [wholeTripBudget, setWholeTripBudget] = useState(false);
  const [budgetView, setBudgetView] = useState<(typeof BUDGET_VIEWS)[number]>(BUDGET_VIEWS[0]);
  const [showBudgetViews, setShowBudgetViews] = useState(false);
  const [plannedBudgetDraft, setPlannedBudgetDraft] = useState<Partial<Record<PlannedBudgetField, string>> | null>(null);
  const [savingPlannedBudget, setSavingPlannedBudget] = useState(false);
  const [plannedBudgetError, setPlannedBudgetError] = useState('');
  const [addingDay, setAddingDay] = useState(false);
  const [dayToDelete, setDayToDelete] = useState<{ day: number; id?: string } | null>(null);
  const [deletingDay, setDeletingDay] = useState(false);
  const [confirmDeleteActivity, setConfirmDeleteActivity] = useState(false);
  const [calendarTextSize, setCalendarTextSize] = useState(1);
  const textOffset = isDetailPage ? CALENDAR_TEXT_SIZES[calendarTextSize].offset : 0;
  const [daysCount, setDaysCount] = useState(propDaysCount);
  const [showCartInDetail, setShowCartInDetail] = useState(false);

  // Khởi tạo dữ liệu
  const initialData = useMemo(() => {
    // 1. Nếu có initialEvents từ props
    if (initialEvents && initialEvents.length > 0) {
      return {
        evs: initialEvents,
        stb: propStandbyPlaces !== undefined ? propStandbyPlaces : [],
      };
    }

    // 2. Mới vào: nếu có propStandbyPlaces (kể cả rỗng []), tôn trọng propStandbyPlaces!
    let stb: StandbyPlaceItem[] = [];
    if (propStandbyPlaces !== undefined) {
      stb = propStandbyPlaces;
    } else {
      // Chỉ fallback khi demo độc lập / không truyền propStandbyPlaces VÀ là Pro
      if (isUserPro) {
        const cityPlaces = getCuratedPlacesForCity(cityName);
        stb = cityPlaces.map((p) => ({
          id: p.id,
          name: p.name,
          category: p.category,
          address: p.address,
          lat: p.lat,
          lng: p.lng,
          cost: p.estimated_cost ?? null,
          suggestedDuration: 90,
        }));
      } else {
        stb = [];
      }
    }

    return { evs: [], stb };
  }, [cityName, propDaysCount, initialEvents, propStandbyPlaces, isUserPro]);

  // State sự kiện và giỏ chờ
  const [events, setEvents] = useState<CalendarEventItem[]>(initialData.evs);
  const [standbyList, setStandbyList] = useState<StandbyPlaceItem[]>(initialData.stb);

  // Refs để luôn đọc giá trị mới nhất trong pointer listeners
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const standbyListRef = useRef(standbyList);
  standbyListRef.current = standbyList;
  const activeDayRef = useRef(activeDay);
  activeDayRef.current = activeDay;
  const lockedItemsRef = useRef(lockedItems);
  lockedItemsRef.current = lockedItems;
  const onlineMembersRef = useRef(onlineMembers);
  onlineMembersRef.current = onlineMembers;

  const eventsChangeDebouncerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const debouncedEventsChange = (events: CalendarEventItem[]) => {
    if (eventsChangeDebouncerRef.current) clearTimeout(eventsChangeDebouncerRef.current);
    eventsChangeDebouncerRef.current = setTimeout(() => {
      onEventsChange?.(events);
      eventsChangeDebouncerRef.current = null;
    }, 300);
  };

  useEffect(() => {
    return () => {
      if (eventsChangeDebouncerRef.current) {
        clearTimeout(eventsChangeDebouncerRef.current);
      }
    };
  }, []);

  // Đồng bộ props
  useEffect(() => {
    setDaysCount(propDaysCount);
    setActiveDay(current => Math.max(1, Math.min(current, propDaysCount)));
  }, [propDaysCount]);

  useEffect(() => {
    if (initialEvents !== undefined) {
      setEvents((prev) => {
        const getSig = (list: CalendarEventItem[]) =>
          list
            .map(
              (e) =>
                `${e.id}-${e.dayNumber}-${e.startHour}-${e.startMinute}-${e.durationMinutes}-${e.cost}`
            )
            .sort()
            .join('|');
        const currentSig = getSig(prev);
        const newSig = getSig(initialEvents || []);
        if (currentSig === newSig) return prev;
        return initialEvents || [];
      });
    }
  }, [initialEvents]);

  useEffect(() => {
    if (propStandbyPlaces !== undefined) {
      setStandbyList((prev) => {
        const getSig = (list: StandbyPlaceItem[]) =>
          list
            .map((s) => `${s.id}-${s.cost}`)
            .sort()
            .join('|');
        const currentSig = getSig(prev);
        const newSig = getSig(propStandbyPlaces || []);
        if (currentSig === newSig) return prev;
        return propStandbyPlaces || [];
      });
    }
  }, [propStandbyPlaces]);

  // Thông báo thay đổi
  const notifyChanges = (newEvents: CalendarEventItem[], newStandby: StandbyPlaceItem[]) => {
    if (onStandbyChange) onStandbyChange(newStandby);
  };

  // State chọn điểm để gán nhanh (1-click place)
  const [selectedPlaceToPlace, setSelectedPlaceToPlace] = useState<StandbyPlaceItem | null>(null);

  // State chọn mốc giờ mục tiêu trên mobile (R3)
  const [selectedTargetHour, setSelectedTargetHour] = useState<number | null>(null);

  // Xóa slot mục tiêu khi đổi ngày để tránh gán nhầm
  useEffect(() => {
    setSelectedTargetHour(null);
  }, [activeDay]);

  // State toast thông báo kết quả tối ưu
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Helper hiển thị toast: hủy timer cũ trước khi tạo mới, dọn khi unmount
  const showToast = React.useCallback((msg: string, ms = 3000) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, ms);
  }, []);

  // Dọn timer toast khi component unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // State cho tính năng Khám phá thêm địa điểm (Pro)
  const [isExploringMore, setIsExploringMore] = useState(false);
  const [exploreUserInput, setExploreUserInput] = useState('');
  const [showExplorePrompt, setShowExplorePrompt] = useState(false);



  // ── STATE CHI TIÊU THỰC TẾ & NHẬT KÝ THEO TỪNG NGÀY & ĐỊA ĐIỂM ──
  const [expenseLogs, setExpenseLogs] = useState<ExpenseLogItem[]>(() => {
    // 1. Khởi tạo trực tiếp từ budgetBreakdown?.expense_logs từ Server nếu có
    if (Array.isArray(budgetBreakdown?.expense_logs) && budgetBreakdown.expense_logs.length > 0) {
      return budgetBreakdown.expense_logs.map((d: any) => normalizeExpenseLogItem(d));
    }
    // 2. Fallback chỉ theo tripId (TUYỆT ĐỐI không đọc theo cityName)
    if (typeof window !== 'undefined' && window.localStorage && tripId) {
      try {
        const tripSaved = window.localStorage.getItem(`vivu_budget_logs_trip_${tripId}`);
        if (tripSaved) {
          const parsed = JSON.parse(tripSaved);
          if (Array.isArray(parsed) && parsed.length > 0) return parsed.map((d: any) => normalizeExpenseLogItem(d));
        }
      } catch (e) {}
    }
    return [];
  });

  // Đồng bộ expenseLogs khi budgetBreakdown?.expense_logs từ server thay đổi
  useEffect(() => {
    if (Array.isArray(budgetBreakdown?.expense_logs)) {
      const serverMapped: ExpenseLogItem[] = budgetBreakdown.expense_logs.map((d: any) => normalizeExpenseLogItem(d));
      setExpenseLogs((prev) => {
        const serverIds = new Set(serverMapped.map((m) => m.id));
        const localPending = prev.filter((p) => !serverIds.has(p.id) && (p as any).isPendingLocal === true);
        return [...localPending, ...serverMapped];
      });
    }
  }, [budgetBreakdown?.expense_logs]);

  // Lắng nghe broadcast chi tiêu thời gian thực trên topic trip:${tripId} (server cũng phát sau mỗi lần ghi DB)
  const { send: tripSend } = useRealtimeChannel(tripId ? tripTopic(tripId) : null, {
    onBroadcast: {
      expenses_updated: (payload: any) => {
        if (!payload) return;
        if (payload.action === 'add' && payload.log) {
          const mapped = normalizeExpenseLogItem(payload.log);
          setExpenseLogs((prev) => {
            if (prev.some((l) => l.id === mapped.id)) return prev;
            return [mapped, ...prev];
          });
        } else if (payload.action === 'edit' && payload.log) {
          const mapped = normalizeExpenseLogItem(payload.log);
          setExpenseLogs((prev) => prev.map((l) => (l.id === mapped.id ? { ...l, ...mapped } : l)));
        } else if (payload.action === 'delete' && payload.logId) {
          setExpenseLogs((prev) => prev.filter((l) => l.id !== payload.logId));
        } else if (payload.action === 'clear') {
          setExpenseLogs([]);
        }
      },
    },
  });

  // Broadcast thay đổi chi tiêu tới các thành viên khác trong chuyến đi qua Supabase Realtime
  const broadcastExpenseChange = (
    action: 'add' | 'edit' | 'delete' | 'clear',
    log?: ExpenseLogItem,
    logId?: string
  ) => {
    if (!tripId) return;
    tripSend('expenses_updated', { action, log, logId });
  };

  // Load chi tiêu từ DB API khi tripId có (đồng bộ đa người dùng trong chuyến đi)
  useEffect(() => {
    if (!tripId || !isDetailPage) return;
    const catLabelsMap: Record<string, string> = {
      dining: 'Ăn uống',
      cafe: 'Cà phê',
      hotel: 'Nghỉ ngơi',
      attraction: 'Vui chơi',
      other: 'Khác',
    };

    const mapResponse = (data: any[]) => {
      if (!Array.isArray(data)) return [];
      return data.map((d: any) => normalizeExpenseLogItem(d));
    };

    api.get(`/trips/${tripId}/expenses`)
      .then((r: any) => {
        const raw = Array.isArray(r?.data) ? r.data : (Array.isArray(r) ? r : []);
        const mapped = mapResponse(raw);
        if (mapped.length > 0) {
          setExpenseLogs((prev) => {
            const serverIds = new Set(mapped.map((m) => m.id));
            const localOnly = prev.filter((p) => !serverIds.has(p.id) && (p as any).isPendingLocal === true);
            return [...localOnly, ...mapped];
          });
        }
      })
      .catch(() => {
        api.get(`/trips/${tripId}/expenses`)
          .then((r: any) => {
            const raw = Array.isArray(r?.data) ? r.data : (Array.isArray(r) ? r : []);
            const mapped = mapResponse(raw);
            if (mapped.length > 0) {
              setExpenseLogs((prev) => {
                const serverIds = new Set(mapped.map((m) => m.id));
                const localOnly = prev.filter((p) => !serverIds.has(p.id) && (p as any).isPendingLocal === true);
                return [...localOnly, ...mapped];
              });
            }
          })
          .catch(() => {});
      });
  }, [tripId, isDetailPage]);

  // Tự động phân loại 5 hạng mục từ nhật ký chi tiêu
  const actualExpenses = useMemo(() => {
    const acc = { dining: 0, cafe: 0, hotel: 0, attraction: 0, other: 0 };
    expenseLogs.forEach((log) => {
      if (acc[log.category] !== undefined) {
        acc[log.category] += Number(log.amount) || 0;
      } else {
        acc.other += Number(log.amount) || 0;
      }
    });
    return acc;
  }, [expenseLogs]);

  // Map chi phí thực tế vào từng sự kiện lịch trình (để hiển thị badge và nút sửa trực tiếp)
  const eventExpenseMap = useMemo(() => {
    const map: Record<string, { total: number; logs: ExpenseLogItem[] }> = {};
    expenseLogs.forEach((log) => {
      if (log.placeId) {
        if (!map[log.placeId]) {
          map[log.placeId] = { total: 0, logs: [] };
        }
        map[log.placeId].total += Number(log.amount) || 0;
        map[log.placeId].logs.push(log);
      }
    });
    return map;
  }, [expenseLogs]);

  // State modal ghi / sửa chi tiêu theo ngày & địa điểm
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [deletingExpenseId, setDeletingExpenseId] = useState<string | null>(null);
  const [deleteExpenseError, setDeleteExpenseError] = useState('');
  const pendingExpenseCreates = useRef(new Map<string, Promise<unknown>>());
  const [expenseForActivity, setExpenseForActivity] = useState(false);
  const expenseScrollViewRef = useRef<ScrollView>(null);
  const [selectedExpenseDay, setSelectedExpenseDay] = useState<number>(1);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string>(''); // eventId hoặc 'custom'
  const [customPlaceName, setCustomPlaceName] = useState<string>('');
  const [manualCategory, setManualCategory] = useState<'dining' | 'cafe' | 'hotel' | 'attraction' | 'other' | null>(null);
  const [expenseAmountInput, setExpenseAmountInput] = useState<string>('');
  const [expenseNoteInput, setExpenseNoteInput] = useState<string>('');
  const [editingLogId, setEditingLogId] = useState<string | null>(null); // null = tạo mới, string = sửa log này

  // Modal xem nhật ký & sửa sai
  const [showExpenseLogModal, setShowExpenseLogModal] = useState<boolean>(false);
  const [filterLogDay, setFilterLogDay] = useState<number | 'all'>('all');

  // Tự động cache logs theo tripId (TUYỆT ĐỐI không lưu theo cityName để tránh lẫn lộn giữa các chuyến đi)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.localStorage && tripId) {
      try {
        window.localStorage.setItem(`vivu_budget_logs_trip_${tripId}`, JSON.stringify(expenseLogs));
        window.localStorage.setItem(`vivu_budget_actual_trip_${tripId}`, JSON.stringify(actualExpenses));
      } catch (e) {}
    }
  }, [expenseLogs, actualExpenses, tripId]);

  // ── REAL POINTER DRAG & DROP STATE ──
  const [pointerDrag, setPointerDrag] = useState<{
    type: 'event' | 'standby' | 'resize';
    id: string;
    item: StandbyPlaceItem | CalendarEventItem;
    pointerId: number;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    offsetY: number;
  } | null>(null);
  const pointerDragRef = useRef(pointerDrag);

  const pendingPatchRef = useRef<{ events: CalendarEventItem[]; timestamp: number } | null>(null);

  // ── GRANULAR REALTIME DELTA SYNC ──
  useEffect(() => {
    if (!externalDelta) return;
    if (externalDelta.type === 'move_event') {
      const { eventId, placeId, dayNumber, startHour, startMinute, durationMinutes } = externalDelta;
      setEvents((prev) => {
        const next = prev.map((ev) => {
          const match =
            ev.id === eventId ||
            (placeId && (ev.placeId === placeId || ev.id === `ev-${placeId}`));
          if (match) {
            return {
              ...ev,
              dayNumber,
              startHour,
              startMinute: startMinute !== undefined ? startMinute : ev.startMinute,
              durationMinutes: durationMinutes || ev.durationMinutes,
            };
          }
          return ev;
        });
        eventsRef.current = next;
        return next;
      });
    } else if (externalDelta.type === 'assign_standby') {
      const { event, placeId } = externalDelta;
      setEvents((prev) => {
        const exists = prev.some(
          (e) => e.id === event.id || (placeId && (e.placeId === placeId || e.id === `ev-${placeId}`))
        );
        if (exists) return prev;
        const next = [...prev, event];
        eventsRef.current = next;
        return next;
      });
      setStandbyList((prev) => {
        const next = prev.filter((s) => s.id !== placeId && s.id !== event.placeId);
        standbyListRef.current = next;
        return next;
      });
    } else if (externalDelta.type === 'return_standby') {
      const { eventId, placeId, standbyItem } = externalDelta;
      setEvents((prev) => {
        const next = prev.filter((e) => e.id !== eventId && (!placeId || e.placeId !== placeId));
        eventsRef.current = next;
        return next;
      });
      setStandbyList((prev) => {
        const exists = prev.some((s) => s.id === standbyItem.id || (placeId && s.id === placeId));
        if (exists) return prev;
        const next = [...prev, standbyItem];
        standbyListRef.current = next;
        return next;
      });
    } else if (externalDelta.type === 'delete_event') {
      const { eventId, placeId } = externalDelta;
      setEvents((prev) => {
        const next = prev.filter((e) => e.id !== eventId && (!placeId || e.placeId !== placeId));
        eventsRef.current = next;
        return next;
      });
    }
  }, [externalDelta]);

  // ── SMART CONCURRENT RECONCILIATION FOR EXTERNAL FULL PATCH ──
  useEffect(() => {
    if (externalPatch && externalPatch.length > 0 && patchTimestamp) {
      console.log('[ViVu Workspace] Applying externalPatch, events count:', externalPatch.length, 'isDragging:', !!pointerDragRef.current);
      if (!pointerDragRef.current) {
        setEvents((prev) => {
          if (!prev || prev.length === 0) {
            eventsRef.current = externalPatch;
            return externalPatch;
          }
          const incomingMap = new Map(externalPatch.map((e) => [e.placeId || e.id, e]));
          const next = prev.map((ev) => {
            const key = ev.placeId || ev.id;
            const incoming = incomingMap.get(key);
            if (!incoming) return ev;
            incomingMap.delete(key);
            if (
              incoming.dayNumber !== ev.dayNumber ||
              incoming.startHour !== ev.startHour ||
              incoming.startMinute !== ev.startMinute ||
              incoming.durationMinutes !== ev.durationMinutes
            ) {
              return {
                ...ev,
                dayNumber: incoming.dayNumber,
                startHour: incoming.startHour,
                startMinute: incoming.startMinute,
                durationMinutes: incoming.durationMinutes || ev.durationMinutes,
              };
            }
            return ev;
          });
          for (const newEv of incomingMap.values()) {
            next.push(newEv);
          }
          eventsRef.current = next;
          return next;
        });
        pendingPatchRef.current = null;
      } else {
        // Lưu lại để apply sau khi thả
        pendingPatchRef.current = { events: externalPatch, timestamp: patchTimestamp };
      }
    }
  }, [patchTimestamp, externalPatch]);

  const [hoveredMinute, setHoveredMinute] = useState<number | null>(null);
  const [hoveredCartZone, setHoveredCartZone] = useState(false);
  const [hoveredDayTab, setHoveredDayTab] = useState<number | null>(null);
  const [highlightedEventId, setHighlightedEventId] = useState<string | null>(null);

  // Bộ lọc khung giờ và điều hướng thời gian trên Mobile
  const [mobileTimeFilter, setMobileTimeFilter] = useState<'all' | 'morning' | 'afternoon' | 'evening'>('all');
  const [movingEvent, setMovingEvent] = useState<CalendarEventItem | null>(null);
  const [selectedMoveDay, setSelectedMoveDay] = useState<number>(activeDay);
  const [moveTime, setMoveTime] = useState('');
  const [moveEndTime, setMoveEndTime] = useState<string | null>(null);
  const [moveTimeError, setMoveTimeError] = useState('');
  const [addActivitySlot, setAddActivitySlot] = useState<(CalendarSlot & { showCart?: boolean }) | null>(null);
  const timelineScroll = useRef<ScrollView>(null);
  const [mobileAgenda, setMobileAgenda] = useState(false);
  const timelineOffset = useRef(0);
  const nativeDragScroll = useRef({ startOffset: 0, left: 0, top: 0, width: 0, height: 0 });
  const nativeDragFrame = useRef<number | null>(null);

  const openMoveDialog = (event: CalendarEventItem) => {
    setSelectedMoveDay(event.dayNumber);
    setMoveTime(formatCalendarTime(eventStart(event)));
    setMoveEndTime(null);
    setMoveTimeError('');
    setMovingEvent(event);
  };

  const displayedHours = useMemo(() => {
    if (isDesktop || mobileTimeFilter === 'all') return HOURS;
    if (mobileTimeFilter === 'morning') return HOURS.filter((h) => h < 12);
    if (mobileTimeFilter === 'afternoon') return HOURS.filter((h) => h >= 12 && h < 18);
    if (mobileTimeFilter === 'evening') return HOURS.filter((h) => h >= 18 && h <= 23);
    return HOURS;
  }, [isDesktop, mobileTimeFilter]);

  // Sự kiện của ngày đang kích hoạt (sắp xếp theo thời gian)
  const currentDayEvents = useMemo(() => {
    return events
      .filter((ev) => Number(ev.dayNumber) === Number(activeDay))
      .sort((a, b) => eventStart(a) - eventStart(b));
  }, [events, activeDay]);

  const firstTimelineMinute = displayedHours[0] * 60;
  const lastTimelineMinute = (displayedHours[displayedHours.length - 1] + 1) * 60;
  const timelineDays = useMemo(() => isDesktop && wholeTripBudget
    ? Array.from({ length: daysCount }, (_, index) => index + 1)
    : [activeDay], [activeDay, daysCount, isDesktop, wholeTripBudget]);
  const timelineTiles = useMemo(
    () => timelineDays.flatMap((day, dayIndex) => layoutTimeline(events
      .filter((event) => event.dayNumber === day).sort((a, b) => eventStart(a) - eventStart(b)),
      firstTimelineMinute, lastTimelineMinute).map((tile) => ({ ...tile, dayIndex }))),
    [events, firstTimelineMinute, lastTimelineMinute, timelineDays]
  );
  const occupiedSlots = useMemo(() => {
    const slots = new Set<string>();
    for (const { event, start, end } of timelineTiles) {
      for (let minute = Math.ceil(start / 30) * 30; minute < end; minute += 30) slots.add(`${event.dayNumber}-${minute}`);
    }
    return slots;
  }, [timelineTiles]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const firstEvent = eventsRef.current.reduce((earliest, event) =>
        event.dayNumber === activeDay ? Math.min(earliest, eventStart(event)) : earliest, Infinity);
      const defaultStart = isDesktop || !Number.isFinite(firstEvent) ? Math.min(6 * 60, firstEvent) : firstEvent - 30;
      timelineScroll.current?.scrollTo({ y: Math.max(0, defaultStart - firstTimelineMinute) * PIXELS_PER_MINUTE, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeDay, mobileTimeFilter, firstTimelineMinute, mobileAgenda, isDesktop]);

  const budgetSummary = useMemo(() => {
    const plannedByDay = budgetBreakdown?.planned_by_day;
    const dayPlans = wholeTripBudget ? Object.values(plannedByDay ?? {}) : [plannedByDay?.[activeDay]];
    const scopeLogs = wholeTripBudget ? expenseLogs : expenseLogs.filter(log => log.dayNumber === activeDay);
    const categories = BUDGET_CATEGORIES.map(([key, label]) => {
      const amounts = dayPlans.flatMap(day => day?.[key] == null ? [] : [day[key]]);
      return {
        key, label,
        planned: amounts.length ? amounts.reduce((sum, amount) => sum + amount, 0) : null,
        spent: scopeLogs.filter(log => log.category === key).reduce((sum, log) => sum + log.amount, 0),
      };
    });
    const dayTotals = dayPlans.flatMap(day => {
      if (day?.total != null) return [day.total];
      const amounts = BUDGET_CATEGORIES.flatMap(([key]) => day?.[key] == null ? [] : [day[key]]);
      return amounts.length ? [amounts.reduce((sum, amount) => sum + amount, 0)] : [];
    });
    return {
      categories,
      planned: dayTotals.length ? dayTotals.reduce((sum, amount) => sum + amount, 0) : null,
      spent: categories.reduce((sum, category) => sum + category.spent, 0),
    };
  }, [activeDay, budgetBreakdown?.planned_by_day, expenseLogs, wholeTripBudget]);

  const openPlannedBudget = () => {
    const saved = budgetBreakdown?.planned_by_day?.[activeDay];
    setPlannedBudgetDraft(Object.fromEntries(PLANNED_BUDGET_FIELDS.map(([key]) => [key, String(saved?.[key] ?? '')])));
    setPlannedBudgetError('');
  };

  const savePlannedBudget = async () => {
    if (canEditBudget === false || !tripId || !plannedBudgetDraft || savingPlannedBudget) return;
    const amounts: PlannedDayBudget = {};
    for (const [key, label] of PLANNED_BUDGET_FIELDS) {
      const value = plannedBudgetDraft[key]?.trim();
      if (!value) continue;
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        setPlannedBudgetError('Nhập số tiền VND nguyên, từ 0 trở lên cho mục ' + label + '.');
        return;
      }
      amounts[key] = Number(value);
    }

    setSavingPlannedBudget(true);
    setPlannedBudgetError('');
    try {
      await api.put('/trips/' + tripId + '/planned-budget/' + activeDay, amounts);
      await onTripDataChanged?.();
      setPlannedBudgetDraft(null);
    } catch (err: any) {
      setPlannedBudgetError(err.response?.data?.error || 'Chưa lưu được ngân sách dự định. Hãy thử lại.');
    } finally {
      setSavingPlannedBudget(false);
    }
  };

  // Tổng tiền thực tế đã dùng từ 5 hạng mục
  const totalActual = useMemo(() => {
    return (
      (actualExpenses.dining || 0) +
      (actualExpenses.cafe || 0) +
      (actualExpenses.hotel || 0) +
      (actualExpenses.attraction || 0) +
      (actualExpenses.other || 0)
    );
  }, [actualExpenses]);


  // Mở modal thêm chi tiêu cho một ngày cụ thể (hoặc một sự kiện cụ thể)
  const openAddExpenseModal = (
    day?: number,
    preselectedEventId?: string,
    defaultCategory?: 'dining' | 'cafe' | 'hotel' | 'attraction' | 'other'
  ) => {
    if (canEditBudget === false) return;
    setDeleteExpenseError('');
    const targetDay = day || activeDay;
    setSelectedExpenseDay(targetDay);
    setEditingLogId(null);

    const dayEvs = events.filter((e) => Number(e.dayNumber) === Number(targetDay));
    setExpenseForActivity(dayEvs.some((event) => event.id === preselectedEventId));
    if (preselectedEventId) {
      const ev = dayEvs.find((e) => e.id === preselectedEventId);
      if (ev) {
        setSelectedPlaceId(ev.id);
        setCustomPlaceName(ev.title);
        setExpenseAmountInput('');
        const autoCat = autoClassifyCategory(ev.category, ev.title);
        setManualCategory(autoCat.key);
      } else {
        setSelectedPlaceId('custom');
        setCustomPlaceName('');
        setExpenseAmountInput('');
        setManualCategory(defaultCategory || 'dining');
      }
    } else if (dayEvs.length > 0) {
      const match = defaultCategory
        ? dayEvs.find((e) => autoClassifyCategory(e.category, e.title).key === defaultCategory) || dayEvs[0]
        : dayEvs[0];
      setSelectedPlaceId(match.id);
      setCustomPlaceName(match.title);
      setExpenseAmountInput('');
      const autoCat = autoClassifyCategory(match.category, match.title);
      setManualCategory(autoCat.key);
    } else {
      setSelectedPlaceId('custom');
      setCustomPlaceName('');
      setExpenseAmountInput('');
      setManualCategory(defaultCategory || 'dining');
    }

    setExpenseNoteInput('');
    setExpenseModalOpen(true);
  };

  // Mở modal sửa một bản ghi chi tiêu đã có (thích sửa lúc nào cũng được!)
  const openEditExpenseLog = (log: ExpenseLogItem) => {
    if (canEditBudget === false) return;
    setDeleteExpenseError('');
    setExpenseForActivity(Boolean(log.placeId && log.placeId !== 'custom'));
    setEditingLogId(log.id);
    setSelectedExpenseDay(log.dayNumber);
    setSelectedPlaceId(log.placeId || 'custom');
    setCustomPlaceName(log.placeName);
    setManualCategory(log.category);
    setExpenseAmountInput(String(log.amount));
    setExpenseNoteInput(log.note);
    setExpenseModalOpen(true);
    setShowExpenseLogModal(false);
  };

  // Đổi ngày trong modal -> tự động cập nhật danh sách địa điểm của ngày đó
  const handleChangeExpenseDayInModal = (newDay: number) => {
    setSelectedExpenseDay(newDay);
    const dayEvs = events.filter((e) => Number(e.dayNumber) === Number(newDay));
    if (dayEvs.length > 0) {
      const first = dayEvs[0];
      setSelectedPlaceId(first.id);
      setCustomPlaceName(first.title);
      const autoCat = autoClassifyCategory(first.category, first.title);
      setManualCategory(autoCat.key);
      if (!editingLogId) {
        setExpenseAmountInput('');
      }
    } else {
      setSelectedPlaceId('custom');
      setCustomPlaceName('');
      setManualCategory('dining');
      if (!editingLogId) {
        setExpenseAmountInput('');
      }
    }
  };

  // Chọn địa điểm trong ngày đó -> TỰ ĐỘNG PHÂN LOẠI
  const handleSelectPlaceInModal = (placeId: string) => {
    setSelectedPlaceId(placeId);
    if (placeId === 'custom') {
      setCustomPlaceName('');
      setManualCategory('other');
      setTimeout(() => {
        expenseScrollViewRef.current?.scrollToEnd({ animated: true });
      }, 100);
    } else {
      const ev = events.find((e) => e.id === placeId);
      if (ev) {
        setCustomPlaceName(ev.title);
        const autoCat = autoClassifyCategory(ev.category, ev.title);
        setManualCategory(autoCat.key);
        if (!expenseAmountInput && ev.cost != null) {
          setExpenseAmountInput(String(ev.cost));
        }
      }
    }
  };

  // Lưu chi tiêu (thêm mới hoặc cập nhật bản ghi đang sửa)
  const handleSaveExpense = () => {
    if (canEditBudget === false || deletingExpenseId) return;
    const num = parseCurrencyInput(expenseAmountInput);
    if (num <= 0) {
      showToast('Vui lòng nhập số tiền chi tiêu hợp lệ (> 0đ)', 3000);
      return;
    }

    let placeTitle = '';
    let categoryKey: 'dining' | 'cafe' | 'hotel' | 'attraction' | 'other' = 'dining';

    if (selectedPlaceId && selectedPlaceId !== 'custom') {
      const ev = events.find((e) => e.id === selectedPlaceId);
      if (ev) {
        placeTitle = ev.title;
        categoryKey = manualCategory || autoClassifyCategory(ev.category, ev.title).key;
      } else {
        placeTitle = customPlaceName.trim() || 'Chi phí ngoài lịch';
        categoryKey = manualCategory || 'other';
      }
    } else {
      placeTitle = customPlaceName.trim() || 'Chi phí ngoài lịch';
      categoryKey = manualCategory || autoClassifyCategory(undefined, placeTitle).key;
    }

    const catLabels: Record<string, string> = {
      dining: 'Ăn uống',
      cafe: 'Cà phê',
      hotel: 'Nghỉ ngơi',
      attraction: 'Vui chơi',
      other: 'Khác',
    };

    const now = new Date();
    const timeStr = `${now.getHours() < 10 ? '0' + now.getHours() : now.getHours()}:${now.getMinutes() < 10 ? '0' + now.getMinutes() : now.getMinutes()} ${now.getDate()}/${now.getMonth() + 1}`;

    if (editingLogId) {
      // Cập nhật bản ghi có sẵn (thích sửa lúc nào cũng được)
      const currentEditing = expenseLogs.find((l) => l.id === editingLogId);
      const oldEntry: ExpenseLogEditHistoryEntry = {
        editedAt: new Date().toISOString(),
        previousAmount: currentEditing ? currentEditing.amount : num,
        previousNote: currentEditing ? currentEditing.note : '',
        previousPlaceName: currentEditing ? currentEditing.placeName : placeTitle,
      };
      const updatedLog: ExpenseLogItem = {
        id: editingLogId,
        dayNumber: selectedExpenseDay,
        placeId: selectedPlaceId !== 'custom' ? selectedPlaceId : undefined,
        placeName: placeTitle,
        category: categoryKey,
        categoryLabel: catLabels[categoryKey] || 'Chi tiêu',
        amount: num,
        note: expenseNoteInput.trim() || `Chi tiêu tại ${placeTitle}`,
        timestamp: timeStr,
        editHistory: currentEditing ? [...(currentEditing.editHistory || []), oldEntry] : [oldEntry],
        isEdited: true,
      };

      // 1. CẬP NHẬT OPTIMISTIC STATE NGAY LẬP TỨC
      setExpenseLogs((prev) => prev.map((l) => (l.id === editingLogId ? updatedLog : l)));
      showToast(`✓ Đã cập nhật chi tiêu "${placeTitle}" thành ${(num / 1000).toLocaleString('vi-VN')}k!`, 3500);

      // 2. Broadcast realtime tới các thành viên khác trong chuyến đi
      broadcastExpenseChange('edit', updatedLog);

      // 3. Đồng bộ API ngầm nếu đang trong chi tiết chuyến đi
      if (tripId && isDetailPage) {
        api.put(`/trips/${tripId}/expenses/${editingLogId}`, {
          place_name: placeTitle,
          category: categoryKey,
          amount: num,
          note: expenseNoteInput.trim() || `Chi tiêu tại ${placeTitle}`,
          day_number: selectedExpenseDay,
          place_id: selectedPlaceId !== 'custom' ? selectedPlaceId : null,
        }).catch((err) => {
          console.warn('[ViVu Expense] Error updating expense log:', err);
        });
      }
    } else {
      // Thêm mới khoản chi tiêu
      const tempId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newLog: ExpenseLogItem = {
        id: tempId,
        timestamp: timeStr,
        dayNumber: selectedExpenseDay,
        placeId: selectedPlaceId !== 'custom' ? selectedPlaceId : undefined,
        placeName: placeTitle,
        category: categoryKey,
        categoryLabel: catLabels[categoryKey] || 'Chi tiêu',
        amount: num,
        note: expenseNoteInput.trim() || `Chi tiêu tại ${placeTitle}`,
      };
      (newLog as any).isPendingLocal = true;

      // 1. CẬP NHẬT OPTIMISTIC STATE NGAY LẬP TỨC — BẢNG & MODAL CẬP NHẬT TỨC THÌ!
      setExpenseLogs((prev) => [newLog, ...prev]);
      showToast(`✓ Đã ghi Ngày ${selectedExpenseDay}: "${placeTitle}" +${(num / 1000).toLocaleString('vi-VN')}k [${catLabels[categoryKey]}]!`, 3500);

      // 2. Bắn realtime broadcast qua Supabase channel
      broadcastExpenseChange('add', newLog);
      onUserAction?.('đã ghi chi tiêu', 'record_expense', placeTitle, tempId);

      // 3. Gửi API lưu vào cơ sở dữ liệu ngầm (không chặn giao diện, không làm mất state)
      if (tripId && isDetailPage) {
        const payload = {
          id: tempId,
          place_name: placeTitle,
          category: categoryKey,
          amount: num,
          note: expenseNoteInput.trim() || `Chi tiêu tại ${placeTitle}`,
          day_number: selectedExpenseDay,
          place_id: selectedPlaceId !== 'custom' ? selectedPlaceId : null,
        };

        const path = '/trips/' + tripId + '/expenses';
        const request = api.post(path, payload)
          .catch(() => api.post(path, payload))
          .then(({ data }) => {
            const saved = normalizeExpenseLogItem(data);
            setExpenseLogs(prev => prev.map(log => log.id === tempId ? saved : log));
          })
          .catch(() => {})
          .finally(() => pendingExpenseCreates.current.delete(tempId));
        pendingExpenseCreates.current.set(tempId, request);
      }
    }

    setExpenseModalOpen(false);
    setEditingLogId(null);
  };

  const handleDeleteLog = async (logId: string) => {
    if (canEditBudget === false || deletingExpenseId) return;
    const target = expenseLogs.find(log => log.id === logId);
    if (!target) return;
    setDeletingExpenseId(logId);
    setDeleteExpenseError('');
    try {
      if (tripId && isDetailPage) {
        await pendingExpenseCreates.current.get(logId);
        await api.delete('/trips/' + tripId + '/expenses/' + logId);
      } else {
        broadcastExpenseChange('delete', undefined, logId);
      }
      setExpenseLogs(prev => prev.filter(log => log.id !== logId));
      if (editingLogId === logId) {
        setExpenseModalOpen(false);
        setEditingLogId(null);
      }
      showToast('Đã xóa khoản chi ' + target.placeName + '.', 3000);
    } catch (err: any) {
      setDeleteExpenseError(err.response?.data?.error || 'Chưa xóa được khoản chi. Hãy thử lại.');
    } finally {
      setDeletingExpenseId(null);
    }
  };

  // Hàm xóa sạch toàn bộ lịch sử chi tiêu
  const handleClearAllLogs = () => {
    if (canEditBudget === false) return;
    setExpenseLogs([]);
    showToast('✓ Đã xóa sạch toàn bộ lịch sử chi tiêu đã dùng!', 3000);
    broadcastExpenseChange('clear');
    if (tripId && isDetailPage) {
      api.delete(`/trips/${tripId}/expenses`).catch(() => {});
    }
  };

  // ── AI TỰ ĐỘNG TỐI ƯU LỘ TRÌNH VÀ PHÂN BỔ LỊCH TRÌNH TỪ GIỎ HÀNG ──
  const handleAiOptimizeSchedule = () => {
    if (standbyList.length === 0 && events.length === 0) return;

    // Gom tất cả địa điểm hiện có (cả trong giỏ chờ và đã có trong lịch)
    const allPlaces: StandbyPlaceItem[] = [
      ...events.map((e) => ({
        id: e.placeId || e.id,
        name: e.title,
        category: e.category,
        address: e.address,
        lat: e.lat,
        lng: e.lng,
        cost: e.cost,
        suggestedDuration: e.durationMinutes,
        partner_id: e.partner_id,
        is_partner: e.is_partner,
        is_pro_partner: e.is_pro_partner,
        pro_badge: e.pro_badge,
        i18n: e.i18n,
        location_verified: e.location_verified,
        coordinate_source: e.coordinate_source,
        opening_hours: e.opening_hours,
        original_price: e.original_price,
      })),
      ...standbyList,
    ];

    // Loại bỏ trùng lặp
    const uniquePlaces: StandbyPlaceItem[] = [];
    const seen = new Set<string>();
    allPlaces.forEach((p) => {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        uniquePlaces.push(p);
      }
    });

    // Tách riêng khách sạn nếu có
    const hotels = uniquePlaces.filter((p) => {
      const c = (p.category || '').toLowerCase();
      const n = (p.name || '').toLowerCase();
      return (
        c === 'hotel' ||
        c === 'accommodation' ||
        c.includes('khách sạn') ||
        c.includes('nghỉ') ||
        c.includes('homestay') ||
        c.includes('resort') ||
        n.includes('khách sạn') ||
        n.includes('hotel') ||
        n.includes('homestay') ||
        n.includes('resort')
      );
    });
    const nonHotels = uniquePlaces.filter((p) => !hotels.includes(p));

    // Sắp xếp các địa điểm theo khoảng cách địa lý (Nearest Neighbor) để tối ưu đường đi
    const ordered: StandbyPlaceItem[] = [];
    if (nonHotels.length > 0) {
      const remainingPool = [...nonHotels];
      let current = remainingPool.shift()!;
      ordered.push(current);

      while (remainingPool.length > 0) {
        let nearestIdx = 0;
        let minDist = Infinity;
        for (let i = 0; i < remainingPool.length; i++) {
          const cand = remainingPool[i];
          const dist = Math.hypot(
            (Number(cand.lat) || 0) - (Number(current.lat) || 0),
            (Number(cand.lng) || 0) - (Number(current.lng) || 0)
          );
          if (dist < minDist) {
            minDist = dist;
            nearestIdx = i;
          }
        }
        current = remainingPool.splice(nearestIdx, 1)[0];
        ordered.push(current);
      }
    }

    // Các khung giờ khoa học cho từng ngày (Sáng, Trưa, Chiều, Tối)
    const normalTimeSlots = [
      { hour: 8, minute: 0, dur: 90 },   // 08:00 (Cà phê / Đi dạo)
      { hour: 10, minute: 0, dur: 90 },  // 10:00 (Tham quan / Di tích)
      { hour: 12, minute: 0, dur: 90 },  // 12:00 (Ẩm thực đặc sản)
      { hour: 14, minute: 30, dur: 90 }, // 14:30 (Vui chơi / Trải nghiệm)
      { hour: 16, minute: 30, dur: 90 }, // 16:30 (Check-in / Cafe view)
      { hour: 18, minute: 30, dur: 90 }, // 18:30 (Ăn tối / Phố ẩm thực)
      { hour: 20, minute: 30, dur: 75 }, // 20:30 (Chợ đêm / Dạo phố)
    ];

    // Ngày 1 nếu có accommodation thì slot 14:00 - 15:00 đã có khách sạn, các slot trống còn lại:
    const day1TimeSlotsWithHotel = [
      { hour: 8, minute: 0, dur: 90 },   // 08:00 (Cà phê / Đi dạo)
      { hour: 10, minute: 0, dur: 90 },  // 10:00 (Tham quan / Di tích)
      { hour: 12, minute: 0, dur: 90 },  // 12:00 (Ẩm thực đặc sản)
      { hour: 16, minute: 0, dur: 90 },  // 16:00 (Vui chơi / Chiều sau check-in)
      { hour: 18, minute: 30, dur: 90 }, // 18:30 (Ăn tối / Phố ẩm thực)
      { hour: 20, minute: 30, dur: 75 }, // 20:30 (Chợ đêm / Dạo phố)
    ];

    const newEvents: CalendarEventItem[] = [];
    const safeTotalDays = Math.max(1, daysCount);

    // 1. Luôn xếp accommodation vào slot 14:00 Ngày 1 (dayIndex=0, dayNumber=1) TRƯỚC KHI xếp các hoạt động khác
    const nightsCount = Math.max(1, safeTotalDays - 1);
    if (hotels.length > 0) {
      hotels.forEach((h, hIdx) => {
        newEvents.push({
          id: `ev-hotel-${h.id}-${Date.now()}-${hIdx}`,
          placeId: h.id,
          title: h.name,
          category: 'hotel',
          address: h.address,
          lat: h.lat,
          lng: h.lng,
          cost: h.cost == null ? null : h.cost * nightsCount,
          dayNumber: 1,
          startHour: 14,
          startMinute: 0,
          durationMinutes: 60,
          notes: 'Nhận phòng khách sạn & cất hành lý',
        });
      });
    }

    // 2. Sau đó xếp các items còn lại vào các slots còn trống
    ordered.forEach((p, idx) => {
      const targetDay = (idx % safeTotalDays) + 1;
      const dayOrder = Math.floor(idx / safeTotalDays);
      const slotsForDay = (hotels.length > 0 && targetDay === 1) ? day1TimeSlotsWithHotel : normalTimeSlots;
      const slot = slotsForDay[dayOrder % slotsForDay.length] || { hour: 8 + (dayOrder * 2) % 12, minute: 0, dur: 90 };

      newEvents.push({
        id: `ev-opt-${p.id}-${Date.now()}-${idx}`,
        placeId: p.id,
        title: p.name,
        category: p.category,
        address: p.address,
        lat: p.lat,
        lng: p.lng,
        cost: p.cost,
        dayNumber: targetDay,
        startHour: slot.hour,
        startMinute: slot.minute,
        durationMinutes: p.suggestedDuration || slot.dur,
        notes: `AI tối ưu lộ trình ngày ${targetDay}`,
        partner_id: p.partner_id,
        is_partner: p.is_partner,
        is_pro_partner: p.is_pro_partner,
        pro_badge: p.pro_badge,
        i18n: p.i18n,
        location_verified: p.location_verified,
        coordinate_source: p.coordinate_source,
        opening_hours: p.opening_hours,
        original_price: p.original_price,
      });
    });

    const previousByPlace = new Map(eventsRef.current.map(event => [event.placeId || event.id, event]));
    const nextEvents = newEvents.map(event => {
      const previous = previousByPlace.get(event.placeId || event.id);
      const durationMinutes = Math.min(event.durationMinutes, MINUTES_PER_DAY - eventStart(event));
      if (!previous) return { ...event, durationMinutes };
      return {
        ...previous, dayNumber: event.dayNumber, startHour: event.startHour,
        startMinute: event.startMinute, durationMinutes,
      };
    });
    eventsRef.current = nextEvents;
    standbyListRef.current = [];
    setEvents(nextEvents);
    setStandbyList([]);
    onEventsChange?.(nextEvents);
    notifyChanges(nextEvents, []);
    for (const event of nextEvents) {
      const previous = previousByPlace.get(event.placeId || event.id);
      if (!previous) {
        onEventDelta?.({ type: 'assign_standby', event, placeId: event.placeId || event.id, timestamp: Date.now() });
      } else if (previous.dayNumber !== event.dayNumber || eventStart(previous) !== eventStart(event) || previous.durationMinutes !== event.durationMinutes) {
        onEventDelta?.({ type: 'move_event', eventId: event.id, placeId: event.placeId, dayNumber: event.dayNumber,
          startHour: event.startHour, startMinute: event.startMinute, durationMinutes: event.durationMinutes, timestamp: Date.now() });
      }
    }
    showToast('✓ Đã xếp lại lịch theo khoảng cách.', 3500);
  };

  // Tọa độ trung tâm thành phố
  const { centerLat, centerLng } = useMemo(() => {
    const allCoords = [
      ...currentDayEvents.filter((e) => e.lat && e.lng),
      ...standbyList.filter((s) => s.lat && s.lng),
    ];
    if (allCoords.length > 0) {
      const avgLat = allCoords.reduce((acc, c) => acc + Number(c.lat), 0) / allCoords.length;
      const avgLng = allCoords.reduce((acc, c) => acc + Number(c.lng), 0) / allCoords.length;
      return { centerLat: avgLat, centerLng: avgLng };
    }
    const c = getCityCenterCoords(cityName);
    return { centerLat: c.lat, centerLng: c.lng };
  }, [currentDayEvents, standbyList, cityName]);

  // Thêm một địa điểm vào lịch
  const addPlaceToCalendar = (
    place: StandbyPlaceItem,
    targetStart?: number,
    immediate = false,
    targetDay = activeDayRef.current
  ) => {
    if (readOnly) return;
    if (!isUserPro) {
      if (onUpgradePro) onUpgradePro();
      showToast('🔒 Tính năng Khay Giỏ Hàng và Xếp lịch dành riêng cho thành viên Gói PRO!', 3000);
      return;
    }
    // Cảnh báo nếu thêm accommodation khi đã có chỗ ở trong lịch
    const isAccommodation = (cat: string) => {
      const c = (cat || '').toLowerCase();
      return c === 'hotel' || c === 'accommodation' || c.includes('khách sạn') || c.includes('nghỉ') || c.includes('homestay') || c.includes('resort');
    };
    if (isAccommodation(place.category)) {
      const existingAccommodation = eventsRef.current.some((ev) => isAccommodation(ev.category));
      if (existingAccommodation) {
        showToast('⚠️ Lịch đã có chỗ ở rồi! Bạn có chắc muốn thêm nơi ở thứ 2?', 4000);
        // Vẫn tiếp tục thêm nhưng đã cảnh báo user
      }
    }

    let start = targetStart;
    if (start === undefined) {
      const usedHours = new Set(
        eventsRef.current
          .filter((ev) => Number(ev.dayNumber) === Number(targetDay))
          .map((e) => e.startHour)
      );
      start = (HOURS.find((hour) => hour >= 8 && !usedHours.has(hour)) ?? 8) * 60;
    }
    const duration = Math.min(place.suggestedDuration || 90, MINUTES_PER_DAY);
    start = Math.min(start, latestStart(duration));

    const newEvent: CalendarEventItem = {
      id: `ev-${place.id}-${Date.now()}`,
      placeId: place.id,
      title: place.name,
      category: place.category,
      address: place.address,
      lat: place.lat,
      lng: place.lng,
      cost: place.cost,
      dayNumber: targetDay,
      startHour: Math.floor(start / 60),
      startMinute: start % 60,
      durationMinutes: duration,
      partner_id: place.partner_id,
      is_partner: place.is_partner,
      is_pro_partner: place.is_pro_partner,
      pro_badge: place.pro_badge,
      i18n: place.i18n,
      location_verified: place.location_verified,
      coordinate_source: place.coordinate_source,
      opening_hours: place.opening_hours,
      original_price: place.original_price,
    };

    const nextEvents = [...eventsRef.current, newEvent];
    const nextStandby = standbyListRef.current.filter((s) => s.id !== place.id);

    setEvents(nextEvents);
    eventsRef.current = nextEvents;
    if (immediate) {
      if (eventsChangeDebouncerRef.current) clearTimeout(eventsChangeDebouncerRef.current);
      eventsChangeDebouncerRef.current = null;
      onEventsChange?.(nextEvents);
    } else {
      debouncedEventsChange(nextEvents);
    }
    setStandbyList(nextStandby);
    standbyListRef.current = nextStandby;
    setSelectedPlaceToPlace(null);
    setSelectedTargetHour(null);
    notifyChanges(nextEvents, nextStandby);
    onEventDelta?.({
      type: 'assign_standby',
      event: newEvent,
      placeId: place.id,
      timestamp: Date.now(),
    });
    onUserAction?.(`đã thêm "${place.name}"`, 'add_item', place.name, place.id);
    return newEvent;
  };

  const toStandbyPlace = (ev: CalendarEventItem): StandbyPlaceItem => ({
    id: ev.placeId || ev.id,
    name: ev.title,
    category: ev.category,
    address: ev.address,
    lat: ev.lat,
    lng: ev.lng,
    cost: ev.cost,
    suggestedDuration: ev.durationMinutes,
    partner_id: ev.partner_id,
    is_partner: ev.is_partner,
    is_pro_partner: ev.is_pro_partner,
    pro_badge: ev.pro_badge,
    i18n: ev.i18n,
    location_verified: ev.location_verified,
    coordinate_source: ev.coordinate_source,
    opening_hours: ev.opening_hours,
    original_price: ev.original_price,
  });

  // Trả sự kiện từ lịch về giỏ chờ
  const removeEventToStandby = (eventId: string, immediate: boolean = false) => {
    if (readOnly) return;
    if (!isUserPro) {
      if (onUpgradePro) onUpgradePro();
      showToast('🔒 Tính năng Khay Giỏ Hàng dành riêng cho thành viên Gói PRO!', 3000);
      return;
    }
    const ev = eventsRef.current.find((e) => e.id === eventId);
    if (!ev || getLockUser(ev)) return;

    const returnItem = toStandbyPlace(ev);
    const nextEvents = eventsRef.current.filter((e) => e.id !== eventId);
    const nextStandby = [...standbyListRef.current, returnItem];

    setEvents(nextEvents);
    eventsRef.current = nextEvents;
    if (immediate) {
      if (eventsChangeDebouncerRef.current) clearTimeout(eventsChangeDebouncerRef.current);
      eventsChangeDebouncerRef.current = null;
      onEventsChange?.(nextEvents);
    } else {
      debouncedEventsChange(nextEvents);
    }
    setStandbyList(nextStandby);
    standbyListRef.current = nextStandby;
    notifyChanges(nextEvents, nextStandby);
    onEventDelta?.({
      type: 'return_standby',
      eventId,
      placeId: ev.placeId,
      standbyItem: returnItem,
      timestamp: Date.now(),
    });
    onUserAction?.(`đã xóa "${ev.title}"`, 'delete_item', ev.title, ev.id);
  };

  const deleteCalendarActivity = (event: CalendarEventItem) => {
    if (readOnly || getLockUser(event)) return;
    const nextEvents = eventsRef.current.filter(item => item.id !== event.id);
    if (nextEvents.length === eventsRef.current.length) return;
    setEvents(nextEvents);
    eventsRef.current = nextEvents;
    if (eventsChangeDebouncerRef.current) clearTimeout(eventsChangeDebouncerRef.current);
    eventsChangeDebouncerRef.current = null;
    onEventsChange?.(nextEvents);
    onEventDelta?.({ type: 'delete_event', eventId: event.id, placeId: event.placeId, timestamp: Date.now() });
    onUserAction?.('đã xóa hoạt động', 'delete_item', event.title, event.id);
  };

  // Thêm nhanh địa điểm từ giỏ chờ vào ngày được chọn
  const handleQuickAddStandbyToDay = (item: StandbyPlaceItem, targetDay: number) => {
    if (readOnly) return;
    if (!isUserPro) {
      if (onUpgradePro) onUpgradePro();
      showToast('🔒 Tính năng Khay Giỏ Hàng và Xếp lịch dành riêng cho thành viên Gói PRO!', 3000);
      return;
    }
    const dayEvents = eventsRef.current.filter((e) => e.dayNumber === targetDay);
    const occupiedHours = new Set(dayEvents.map((e) => e.startHour));
    const candidateHours = [8, 10, 12, 14, 16, 18, 20, 22];
    let targetHour = candidateHours.find((h) => !occupiedHours.has(h));
    if (!targetHour) {
      for (let h = 6; h <= 23; h++) {
        if (!occupiedHours.has(h)) {
          targetHour = h;
          break;
        }
      }
    }
    if (!targetHour) targetHour = 8;
    const added = addPlaceToCalendar(item, targetHour * 60, true, targetDay);
    if (added) showToast(`✓ Đã xếp "${item.name}" vào Ngày ${targetDay} lúc ${formatCalendarTime(eventStart(added))}!`, 3000);
  };

  // Xử lý nút bấm gán nhanh từ khay giỏ chờ (R3): ưu tiên mốc giờ đã chọn hoặc tự tìm slot trống đầu tiên
  const handleQuickAddPress = (item: StandbyPlaceItem) => {
    if (readOnly) return;
    if (!isUserPro) {
      if (onUpgradePro) onUpgradePro();
      showToast('🔒 Tính năng Khay Giỏ Hàng và Xếp lịch dành riêng cho thành viên Gói PRO!', 3000);
      return;
    }
    if (selectedTargetHour !== null) {
      const added = addPlaceToCalendar(item, selectedTargetHour * 60, true);
      if (added) showToast(`✓ Đã xếp "${item.name}" vào Ngày ${activeDay} lúc ${formatCalendarTime(eventStart(added))}!`, 3000);
      setSelectedTargetHour(null);
    } else {
      handleQuickAddStandbyToDay(item, activeDay);
    }
  };

  const getLockUser = (item: StandbyPlaceItem | CalendarEventItem) => {
    const locks = lockedItemsRef.current;
    const title = 'title' in item ? item.title : item.name;
    const itemId = (item as CalendarEventItem & { item_id?: string }).item_id;
    return locks?.[item.id] || (itemId ? locks?.[itemId] : undefined) || locks?.[title];
  };

  const addFromCart = (placeId: string, { day, minute }: CalendarSlot) => {
    const place = standbyListRef.current.find((item) => item.id === placeId);
    if (!place || getLockUser(place)) return;

    const dayEvents = eventsRef.current.filter((event) => event.dayNumber === day);
    if (dayEvents.some((event) => eventStart(event) <= minute && minute < eventStart(event) + event.durationMinutes)) {
      setAddActivitySlot(null);
      showToast('Khung giờ vừa có hoạt động. Hãy chọn một ô lịch trống khác.');
      return;
    }

    const nextStart = dayEvents.reduce((next, event) => {
      const start = eventStart(event);
      return start > minute ? Math.min(next, start) : next;
    }, MINUTES_PER_DAY);
    const suggestedDuration = Math.min(place.suggestedDuration || 90, nextStart - minute);
    const added = addPlaceToCalendar({ ...place, suggestedDuration }, minute, true, day);
    if (added) {
      setAddActivitySlot(null);
      showToast(`✓ Đã xếp "${added.title}" lúc ${formatCalendarTime(minute)} · Ngày ${day}!`);
    }
  };

  const moveEventToMinute = (eventId: string, start: number, day: number, newDuration?: number) => {
    const event = eventsRef.current.find((item) => item.id === eventId);
    if (!event || readOnly || !isUserPro || getLockUser(event)) return false;
    const durationMinutes = newDuration ?? event.durationMinutes;
    if (eventStart(event) === start && event.dayNumber === day && event.durationMinutes === durationMinutes) return true;

    const moved = { ...event, dayNumber: day, startHour: Math.floor(start / 60), startMinute: start % 60, durationMinutes };
    const nextEvents = eventsRef.current.map((item) => item.id === eventId ? moved : item);
    setEvents(nextEvents);
    eventsRef.current = nextEvents;
    if (eventsChangeDebouncerRef.current) clearTimeout(eventsChangeDebouncerRef.current);
    eventsChangeDebouncerRef.current = null;
    onEventsChange?.(nextEvents);
    onEventDelta?.({
      type: 'move_event',
      eventId,
      placeId: moved.placeId,
      dayNumber: moved.dayNumber,
      startHour: moved.startHour,
      startMinute: moved.startMinute,
      durationMinutes: moved.durationMinutes,
      timestamp: Date.now(),
    });
    notifyChanges(nextEvents, standbyListRef.current);
    showToast('✓ Đã cập nhật "' + moved.title + '" · ' + formatCalendarTime(start) + ' – ' + formatCalendarTime(Math.min(MINUTES_PER_DAY, start + durationMinutes)));
    return true;
  };

  const submitMoveTime = () => {
    if (!movingEvent) return;
    const start = parseCalendarTime(moveTime);
    if (start === null) {
      setMoveTimeError('Nhập giờ hợp lệ theo định dạng HH:mm.');
      return;
    }
    const end = moveEndTime === null ? start + movingEvent.durationMinutes
      : moveEndTime.trim() === '24:00' ? MINUTES_PER_DAY : parseCalendarTime(moveEndTime);
    if (end === null || end <= start) {
      setMoveTimeError('Giờ kết thúc phải sau giờ bắt đầu.');
      return;
    }
    if (end > MINUTES_PER_DAY) {
      setMoveTimeError('Hoạt động phải kết thúc trước hoặc đúng 24:00.');
      return;
    }
    if (!moveEventToMinute(movingEvent.id, start, selectedMoveDay, end - start)) {
      setMoveTimeError('Hoạt động hiện không thể đổi giờ.');
      return;
    }
    setActiveDay(selectedMoveDay);
    setMovingEvent(null);
  };

  // Thêm địa điểm vào giỏ chờ: Mở thẳng Live Map để người dùng nhặt tiếp vào giỏ
  const handleLoadMoreStandbyPlaces = () => {
    if (onBackToCollecting) {
      onBackToCollecting();
    } else {
      showToast(`💡 Bạn có thể xem và chọn thêm các địa điểm trên bản đồ của ${cityName}!`, 3000);
    }
  };

  const handleExploreMore = async (userRequest?: string) => {
    setShowExplorePrompt(false);
    setIsExploringMore(true);
    try {
      // Gọi AI để lấy gợi ý phù hợp
      const currentStandbyIds = new Set(standbyList.map((s) => s.id));
      const currentEventTitles = new Set(events.map((e) => (e.title || '').toLowerCase().trim()));

      // Build current itinerary snapshot để gửi AI
      const itinerarySnapshot = {
        days: Array.from({ length: daysCount }, (_, i) => ({
          day_number: i + 1,
          items: events
            .filter((e) => e.dayNumber === i + 1)
            .map((e) => ({ title: e.title, item_type: e.category || 'attraction' }))
        }))
      };

      // Thử gọi AI API
      try {
        if (tripId) {
          const resp = await api.post('/trips/pregen-places', {
            trip_id: tripId,
            destination_city: cityName,
            days_count: daysCount,
            budget_total: totalBudget,
            preferences: { user_request: userRequest || 'Gợi ý thêm địa điểm hay' }
          });
          const rawPlaces = resp?.data?.places || [];
          const newPlaces = rawPlaces
            .filter(
              (p: any) => !currentStandbyIds.has(p.id) && !currentEventTitles.has((p.name || '').toLowerCase().trim())
            )
            .map((p: any) => ({
              id: p.id,
              name: p.name,
              category: p.category || 'attraction',
              address: p.address || '',
              lat: p.lat,
              lng: p.lng,
              cost: p.estimated_cost ?? p.cost ?? null,
              suggestedDuration: p.suggestedDuration || 90,
              time: p.suggested_time || p.time || '10:00 - 11:30',
              image: p.image_url || p.image || null,
            }));
          if (newPlaces.length > 0) {
            const nextStandby = [...standbyList, ...newPlaces];
            setStandbyList(nextStandby);
            notifyChanges(events, nextStandby);
            showToast(`✓ AI gợi ý thêm ${newPlaces.length} địa điểm vào Giỏ chờ!`, 3500);
            setIsExploringMore(false);
            return;
          }
        }
      } catch (apiErr) {
        console.warn('[exploreMore] API call failed, fallback to curated', apiErr);
      }

      // Fallback: dùng curated places (logic cũ)
      const cityPlaces = getCuratedPlacesForCity(cityName);
      const more = cityPlaces
        .filter((p) => !currentEventTitles.has((p.name || '').toLowerCase().trim()) && !currentStandbyIds.has(p.id))
        .map((p) => ({
          id: p.id,
          name: p.name,
          category: p.category,
          address: p.address,
          lat: p.lat,
          lng: p.lng,
          cost: p.estimated_cost ?? null,
          suggestedDuration: 90,
        }));
      if (more.length > 0) {
        const nextStandby = [...standbyList, ...more];
        setStandbyList(nextStandby);
        notifyChanges(events, nextStandby);
        showToast(`✓ Đã nạp thêm ${more.length} địa điểm gợi ý vào Giỏ chờ!`, 3000);
      } else {
        showToast('ℹ️ Tất cả các địa điểm gợi ý đã có trong lịch hoặc giỏ!', 3000);
      }
    } finally {
      setIsExploringMore(false);
    }
  };

  // Trên màn hình cảm ứng, chỉ bắt đầu kéo từ tay nắm để phần còn lại vẫn cuộn được.
  const handleStartPointerDrag = (
    item: StandbyPlaceItem | CalendarEventItem,
    type: 'event' | 'standby' | 'resize',
    event: React.PointerEvent<HTMLElement>,
    fromHandle = false,
  ) => {
    if (readOnly || (!isDesktop && !fromHandle) || event.button !== 0 || pointerDragRef.current) return;
    if (!isUserPro) {
      onUpgradePro?.();
      showToast('🔒 Tính năng kéo thả lịch trình dành riêng cho thành viên Gói PRO!');
      return;
    }

    const title = 'title' in item ? item.title : item.name;
    const lockUserId = getLockUser(item);
    if (lockUserId) {
      const member = onlineMembersRef.current?.find((person) => person.user_id === lockUserId);
      showToast('🔒 "' + title + '" đang được ' + (member?.display_name || 'thành viên khác') + ' giữ!');
      return;
    }

    const { clientX, clientY, pointerId } = event;
    const bounds = type === 'standby' ? null : (fromHandle
      ? event.currentTarget.closest('[data-testid^="calendar-event-card-"]')
      : event.currentTarget)?.getBoundingClientRect();
    const drag = {
      type, id: item.id, item, pointerId, startX: clientX, startY: clientY,
      currentX: clientX, currentY: clientY,
      offsetY: bounds ? clientY - (type === 'resize' ? bounds.bottom : bounds.top) : 0,
    };
    pointerDragRef.current = drag;
    setPointerDrag(drag);
    if (fromHandle) event.currentTarget.setPointerCapture(pointerId);
    onUserAction?.('đang kéo "' + title + '"', 'drag_item', title, item.id);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';
  };

  const dragActions = useRef({ moveEventToMinute, addPlaceToCalendar, removeEventToStandby, onUserAction, canEdit: true });
  dragActions.current = { moveEventToMinute, addPlaceToCalendar, removeEventToStandby, onUserAction, canEdit: !readOnly && isUserPro };

  const clearDrag = (drag: NonNullable<typeof pointerDrag>, committed: boolean) => {
    pointerDragRef.current = null;
    setPointerDrag(null);
    setHoveredMinute(null);
    setHoveredCartZone(false);
    setHoveredDayTab(null);

    const pending = pendingPatchRef.current;
    pendingPatchRef.current = null;
    if (pending) {
      const byPlace = new Map(pending.events.map(item => [item.placeId || item.id, item]));
      setEvents(previous => {
        const next = previous.map(item => {
          if (committed && (item.id === drag.id || item.placeId === drag.id)) return item;
          const patch = byPlace.get(item.placeId || item.id);
          return patch ? { ...item, dayNumber: patch.dayNumber, startHour: patch.startHour,
            startMinute: patch.startMinute, durationMinutes: patch.durationMinutes || item.durationMinutes } : item;
        });
        eventsRef.current = next;
        return next;
      });
    }
    const title = 'title' in drag.item ? drag.item.title : drag.item.name;
    dragActions.current.onUserAction?.('đã thả "' + title + '"', 'drag_end', title, drag.id);
  };

  const nativeTargetMinute = (event: CalendarEventItem, startY: number, y: number) => {
    const delta = (y - startY + timelineOffset.current - nativeDragScroll.current.startOffset) / PIXELS_PER_MINUTE;
    const minute = eventStart(event) + Math.round(delta / 5) * 5;
    return Math.min(Math.max(minute, firstTimelineMinute), lastTimelineMinute - 1, latestStart(event.durationMinutes));
  };

  const startNativeDrag = (item: CalendarEventItem, x: number, y: number) => {
    if (pointerDragRef.current || !dragActions.current.canEdit || getLockUser(item)) return false;
    const drag = { type: 'event' as const, id: item.id, item, pointerId: -1, startX: x, startY: y, currentX: x, currentY: y, offsetY: 0 };
    pointerDragRef.current = drag;
    nativeDragScroll.current = { startOffset: timelineOffset.current, left: 0, top: 0, width: 0, height: 0 };
    timelineScroll.current?.getNativeScrollRef()?.measureInWindow((left, top, width, height) => {
      if (pointerDragRef.current?.id === drag.id) Object.assign(nativeDragScroll.current, { left, top, width, height });
    });
    setPointerDrag(drag);
    onTouchDragChange?.(true);
    onUserAction?.('đang kéo "' + item.title + '"', 'drag_item', item.title, item.id);
    return true;
  };

  const previewNativeDrag = () => {
    nativeDragFrame.current = null;
    const drag = pointerDragRef.current;
    if (!drag || drag.pointerId !== -1 || !('durationMinutes' in drag.item)) return;
    const { top, height } = nativeDragScroll.current;
    const y = drag.currentY;
    const edge = height && y >= top && y <= top + height ? (y - top < 36 ? -8 : top + height - y < 36 ? 8 : 0) : 0;
    const offset = Math.max(0, Math.min((lastTimelineMinute - firstTimelineMinute) * PIXELS_PER_MINUTE - height, timelineOffset.current + edge));
    if (edge && offset !== timelineOffset.current) {
      timelineOffset.current = offset;
      timelineScroll.current?.scrollTo({ y: offset, animated: false });
      nativeDragFrame.current = requestAnimationFrame(previewNativeDrag);
    }
    setHoveredMinute(nativeTargetMinute(drag.item, drag.startY, y));
  };

  const moveNativeDrag = (x: number, y: number) => {
    const drag = pointerDragRef.current;
    if (!drag || drag.pointerId !== -1) return;
    drag.currentX = x;
    drag.currentY = y;
    if (nativeDragFrame.current === null) previewNativeDrag();
  };

  const finishNativeDrag = (x: number, y: number, cancelled: boolean) => {
    const drag = pointerDragRef.current;
    if (!drag || drag.pointerId !== -1 || !('durationMinutes' in drag.item)) return;
    if (nativeDragFrame.current !== null) cancelAnimationFrame(nativeDragFrame.current);
    nativeDragFrame.current = null;
    const { left, top, width, height } = nativeDragScroll.current;
    const withinTimeline = !height || (y >= top && y <= top + height && x >= left && x <= left + width);
    const changed = !cancelled && withinTimeline && Math.abs(y - drag.startY) >= 8;
    const { item } = drag;
    const committed = changed && dragActions.current.moveEventToMinute(item.id, nativeTargetMinute(item, drag.startY, y), item.dayNumber);
    clearDrag(drag, committed);
    onTouchDragChange?.(false);
  };

  useEffect(() => () => {
    if (nativeDragFrame.current !== null) cancelAnimationFrame(nativeDragFrame.current);
    if (pointerDragRef.current?.pointerId === -1) onTouchDragChange?.(false);
  }, [onTouchDragChange]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    let frame: number | null = null;

    const targetAtPointer = (drag: NonNullable<typeof pointerDrag>) => {
      const hit = document.elementFromPoint(drag.currentX, drag.currentY);
      const cart = !!hit?.closest('[data-cart-dropzone], [data-cartdropzone], [data-testid*="cart-dropzone"]');
      const dayTab = hit?.closest('[data-testid^="tab-day-"]');
      const day = dayTab ? Number(dayTab.getAttribute('data-testid')?.slice('tab-day-'.length)) : null;
      const track = hit?.closest('[data-testid="calendar-grid-container"]');
      const rect = track?.getBoundingClientRect();
      const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
      const gutter = TIMELINE_GUTTER * zoom;
      let minute: number | null = null;
      let timelineDay: number | null = null;
      if (rect && drag.currentX >= rect.left + gutter) {
        const days = track?.getAttribute('data-timeline-days')?.split(',').map(Number) ?? [];
        const column = Math.floor((drag.currentX - rect.left - gutter) / (rect.width - gutter) * days.length);
        timelineDay = days[column] ?? null;
        const duration = 'durationMinutes' in drag.item ? drag.item.durationMinutes : drag.item.suggestedDuration || 90;
        const offset = firstTimelineMinute + Math.round((drag.currentY - rect.top - drag.offsetY) / (PIXELS_PER_MINUTE * zoom));
        const targetMinute = isDesktop ? offset : Math.round(offset / 5) * 5;
        minute = drag.type === 'resize' && 'startHour' in drag.item
          ? Math.max(eventStart(drag.item) + 1, Math.min(MINUTES_PER_DAY, offset))
          : Math.max(firstTimelineMinute, Math.min(latestStart(duration), targetMinute));
      }
      return { cart, day, minute, timelineDay, hit };
    };

    const updatePreview = (target: ReturnType<typeof targetAtPointer>) => {
      setHoveredMinute(target.minute);
      setHoveredCartZone(target.cart);
      setHoveredDayTab(target.day);
    };

    const scrollNearEdge = () => {
      frame = null;
      const drag = pointerDragRef.current;
      if (!drag) return;
      const target = targetAtPointer(drag);
      updatePreview(target);
      const scroll = target.hit?.closest('[data-testid="calendar-time-grid"]');
      if (!scroll) return;
      const rect = scroll.getBoundingClientRect();
      const delta = drag.currentY < rect.top + 30 ? -10 : drag.currentY > rect.bottom - 30 ? 10 : 0;
      const oldTop = scroll.scrollTop;
      scroll.scrollTop += delta;
      if (scroll.scrollTop !== oldTop) frame = requestAnimationFrame(scrollNearEdge);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const drag = pointerDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const next = { ...drag, currentX: event.clientX, currentY: event.clientY };
      pointerDragRef.current = next;
      setPointerDrag(next);
      updatePreview(targetAtPointer(next));
      if (frame === null) frame = requestAnimationFrame(scrollNearEdge);
    };

    const finishDrag = (cancelled: boolean, event?: PointerEvent) => {
      const drag = pointerDragRef.current;
      if (!drag || (event && event.pointerId !== drag.pointerId)) return;
      const x = event?.clientX ?? drag.currentX;
      const y = event?.clientY ?? drag.currentY;
      const actions = dragActions.current;
      const title = 'title' in drag.item ? drag.item.title : drag.item.name;
      let committed = false;
      if (!cancelled && actions.canEdit && Math.hypot(x - drag.startX, y - drag.startY) >= (drag.type === 'resize' ? 1 : isDesktop ? 3 : 8)) {
        const { cart, day, minute, timelineDay } = targetAtPointer({ ...drag, currentX: x, currentY: y });
        if (drag.type === 'resize') {
          const item = drag.item as CalendarEventItem;
          if (minute !== null) committed = actions.moveEventToMinute(item.id, eventStart(item), item.dayNumber, minute - eventStart(item));
        } else if (cart && drag.type === 'event') {
          actions.removeEventToStandby(drag.id, true);
          committed = true;
          showToast('✓ Đã đưa "' + title + '" về Giỏ chờ!');
        } else if (minute !== null || day !== null) {
          const targetDay = day ?? timelineDay ?? activeDayRef.current;
          if (drag.type === 'event') {
            const item = drag.item as CalendarEventItem;
            committed = actions.moveEventToMinute(drag.id, minute ?? eventStart(item), targetDay);
          } else {
            const item = standbyListRef.current.find((place) => place.id === drag.id);
            const added = item && actions.addPlaceToCalendar(item, minute ?? undefined, true, targetDay);
            if (added) {
              committed = true;
              if (day !== null) setActiveDay(targetDay);
              showToast('✓ Đã xếp "' + title + '" lúc ' + formatCalendarTime(eventStart(added)) + ' · Ngày ' + targetDay + '!');
            }
          }
        }
      }

      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      clearDrag(drag, committed);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };

    const handlePointerUp = (event: PointerEvent) => finishDrag(false, event);
    const handlePointerCancel = (event: PointerEvent) => finishDrag(true, event);
    const handleBlur = () => finishDrag(true);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finishDrag(true);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('keydown', handleEscape);
      if (frame !== null) cancelAnimationFrame(frame);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [showToast, firstTimelineMinute, isDesktop]);

  // Quản lý số ngày
  const handleRemoveDay = async (returnToCart: boolean) => {
    if (!dayToDelete || readOnly || deletingDay || calendarSaving || daysCount <= 1) return;
    const { day, id } = dayToDelete;
    const dayEvents = eventsRef.current.filter(event => event.dayNumber === day);
    if ((isDetailPage && (!id || calendarDayIds?.[day] !== id)) || dayEvents.some(getLockUser)) {
      setDayToDelete(null);
      showToast('Ngày này vừa thay đổi hoặc có hoạt động đang được chỉnh sửa. Hãy thử lại.', 3000);
      return;
    }

    setDeletingDay(true);
    try {
      if (isDetailPage && tripId && id) {
        await api.delete(`/trips/${tripId}/calendar-days/${id}`, { data: { returnToCart } });
        await onTripDataChanged?.();
      } else if (!isDetailPage) {
        const nextEvents = eventsRef.current.filter(event => event.dayNumber !== day)
          .map(event => event.dayNumber > day ? { ...event, dayNumber: event.dayNumber - 1 } : event);
        const nextStandby = returnToCart
          ? [...new Map([...standbyListRef.current, ...dayEvents.map(toStandbyPlace)].map(place => [place.id, place])).values()]
          : standbyListRef.current;
        setEvents(nextEvents);
        eventsRef.current = nextEvents;
        debouncedEventsChange(nextEvents);
        setStandbyList(nextStandby);
        standbyListRef.current = nextStandby;
        notifyChanges(nextEvents, nextStandby);
        setDaysCount(daysCount - 1);
        setActiveDay(current => Math.min(current, daysCount - 1));
      }
      setFilterLogDay('all');
      showToast(`Đã xóa Ngày ${day}.`);
    } catch (err: any) {
      if (err.response?.status === 409) void onTripDataChanged?.();
      showToast(err.response?.data?.error || 'Chưa xóa được ngày. Hãy thử lại.', 3000);
    } finally {
      setDayToDelete(null);
      setDeletingDay(false);
    }
  };

  const handleAddDay = async () => {
    if (readOnly || addingDay || deletingDay) return;
    const nextCount = daysCount + 1;
    setAddingDay(true);
    try {
      if (isDetailPage && tripId) {
        await api.put('/trips/' + tripId + '/calendar-days/' + nextCount);
        await onTripDataChanged?.();
      }
      setDaysCount(current => Math.max(current, nextCount));
      setActiveDay(nextCount);
      setWholeTripBudget(false);
    } catch (err: any) {
      await onTripDataChanged?.();
      showToast(err.response?.data?.error || 'Chưa thêm được ngày. Hãy thử lại.', 3000);
    } finally {
      setAddingDay(false);
    }
  };

  // Mở toàn bộ lộ trình ngày trên Google Maps (Mobile Native)
  const handleOpenGoogleMapsRoute = () => {
    if (currentDayEvents.length === 0) return;
    let url = '';
    if (currentDayEvents.length === 1) {
      const p = currentDayEvents[0];
      const q = p.lat && p.lng ? `${p.lat},${p.lng}` : encodeURIComponent(`${p.title} ${cityName || ''}`);
      url = `https://www.google.com/maps/search/?api=1&query=${q}`;
    } else {
      const p0 = currentDayEvents[0];
      const pn = currentDayEvents[currentDayEvents.length - 1];
      const origin = p0.lat && p0.lng ? `${p0.lat},${p0.lng}` : encodeURIComponent(`${p0.title} ${cityName || ''}`);
      const dest = pn.lat && pn.lng ? `${pn.lat},${pn.lng}` : encodeURIComponent(`${pn.title} ${cityName || ''}`);
      const middle = currentDayEvents.slice(1, -1);
      const waypoints = middle
        .map((p) => (p.lat && p.lng ? `${p.lat},${p.lng}` : encodeURIComponent(`${p.title} ${cityName || ''}`)))
        .join('|');
      url = `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${waypoints ? `&waypoints=${waypoints}` : ''}`;
    }
    Linking.openURL(url).catch(() => {});
  };

  // Mở chỉ đường một điểm trên Google Maps (Mobile Native)
  const handleOpenSinglePlaceMap = (p: CalendarEventItem) => {
    const q = p.lat && p.lng ? `${p.lat},${p.lng}` : encodeURIComponent(`${p.title} ${p.address || ''} ${cityName || ''}`);
    const url = `https://www.google.com/maps/search/?api=1&query=${q}`;
    Linking.openURL(url).catch(() => {});
  };

  // ── HTML GOOGLE MAPS ROUTE PLANNER VIEW ──
  const mapIframeHTML = useMemo(() => {
    if (!showRouteMap) return '';
    const savedView = mapViewports.current[mapViewKey];
    const dayPlaces = currentDayEvents.filter((e) => e.lat && e.lng);
    const standbyCoords = standbyList.filter((s) => s.lat && s.lng);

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
    
    /* Modern Google Maps Pins */
    .gmap-pin-container {
      display: flex;
      flex-direction: column;
      align-items: center;
      cursor: pointer;
    }
    .gmap-pin-time {
      background: #FFFFFF;
      color: #1A73E8;
      font-weight: 800;
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 6px;
      box-shadow: 0 2px 6px rgba(0,0,0,0.25);
      margin-bottom: 2px;
      white-space: nowrap;
      border: 1px solid #1A73E8;
    }
    .gmap-pin-circle {
      width: 32px;
      height: 32px;
      background: linear-gradient(135deg, #1A73E8 0%, #1557B0 100%);
      border: 2.5px solid #FFFFFF;
      border-radius: 50%;
      box-shadow: 0 4px 14px rgba(26,115,232,0.45);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 900;
      font-size: 13px;
      color: #FFFFFF;
      transition: transform 0.15s ease;
    }
    .gmap-pin-circle:hover {
      transform: scale(1.2);
    }
    .gmap-pin-pulse {
      position: absolute;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      background: rgba(26,115,232,0.3);
      animation: pulse 1.8s infinite;
      z-index: -1;
    }
    @keyframes pulse {
      0% { transform: scale(0.8); opacity: 1; }
      100% { transform: scale(1.6); opacity: 0; }
    }

    .standby-pin {
      width: 24px;
      height: 24px;
      background: #FBBC04;
      border: 2px solid #FFFFFF;
      border-radius: 50%;
      box-shadow: 0 2px 8px rgba(0,0,0,0.25);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      transition: transform 0.15s ease;
    }
    .standby-pin:hover {
      transform: scale(1.25);
    }

    /* Route info overlay banner */
    .route-banner {
      position: absolute;
      top: 12px;
      left: 12px;
      right: 12px;
      z-index: 1000;
      background: rgba(255, 255, 255, 0.95);
      backdrop-filter: blur(8px);
      border: 1px solid rgba(26, 115, 232, 0.25);
      border-radius: 12px;
      padding: 10px 14px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: #202124;
    }

    .popup-box {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      min-width: 200px;
      padding: 4px;
    }
    .popup-title { font-size: 14px; font-weight: 800; color: #1B2420; margin-bottom: 2px; }
    .popup-meta { font-size: 11px; color: #5F6368; margin-bottom: 6px; }
    .popup-cost { font-size: 12px; font-weight: 800; color: #0F9D58; margin-bottom: 8px; }
    .popup-btn {
      width: 100%;
      padding: 6px 10px;
      background: #1A73E8;
      color: #fff;
      border: none;
      border-radius: 8px;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div id="route-banner" class="route-banner" style="display: none;"></div>
  <div id="map"></div>
  <script>
    const savedView = ${JSON.stringify(savedView ?? null)};
    const map = L.map('map', { zoomControl: false }).setView(
      savedView ? [savedView.lat, savedView.lng] : [${centerLat}, ${centerLng}], savedView ? savedView.zoom : 13
    );
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    function postMapMessage(payload) {
      const { lat, lng } = map.getCenter();
      const message = { ...payload, day: ${activeDay}, viewport: { lat, lng, zoom: map.getZoom() } };
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
      else window.parent.postMessage(message, '*');
    }

    // Google Maps Roadmap Tiles
    const gLayer = L.tileLayer('https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
      maxZoom: 20,
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
      attribution: '&copy; Google Maps'
    }).addTo(map);

    gLayer.on('tileerror', function() {
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19,
        attribution: '&copy; Esri World Street Map'
      }).addTo(map);
    });

    const dayPlaces = ${JSON.stringify(dayPlaces.map(place => ({ ...place, displayPrice: formatPlacePrice({ estimated_cost: place.cost, original_price: place.original_price, i18n: place.i18n }) }))).replace(/</g, '\\u003c')};
    const standbyList = ${JSON.stringify(standbyCoords.map(place => ({ ...place, displayPrice: formatPlacePrice({ estimated_cost: place.cost, original_price: place.original_price, i18n: place.i18n }) }))).replace(/</g, '\\u003c')};
    const bounds = L.latLngBounds([]);

    // 1. Cắm Markers các điểm của Ngày ${activeDay} theo thứ tự 1, 2, 3...
    dayPlaces.forEach((p, idx) => {
      bounds.extend([p.lat, p.lng]);
      const orderNum = idx + 1;
      const timeStr = String(p.startHour).padStart(2, '0') + ':' + String(p.startMinute || 0).padStart(2, '0');

      const pinHtml = \`
        <div class="gmap-pin-container" onclick="postMapMessage({ type: 'MAP_SELECT_EVENT', eventId: '\${p.id}' })">
          <div class="gmap-pin-time">\${timeStr}</div>
          <div class="gmap-pin-circle">
            \${orderNum === 1 ? '<div class="gmap-pin-pulse"></div>' : ''}
            <span>\${orderNum}</span>
          </div>
        </div>
      \`;

      const icon = L.divIcon({
        className: 'custom-gmap-pin',
        html: pinHtml,
        iconSize: [44, 56],
        iconAnchor: [22, 56],
        popupAnchor: [0, -50]
      });

      const costStr = p.displayPrice;
      L.marker([p.lat, p.lng], { icon })
        .addTo(map)
        .bindPopup(\`
          <div class="popup-box">
            <div class="popup-title">#\${orderNum} · \${p.title}</div>
            <div class="popup-meta">Khung giờ: \${timeStr} · Ngày ${activeDay}</div>
            <div class="popup-cost">Chi phí: \${costStr}</div>
            <div style="font-size:10px; color:#5F6368; line-height:1.3; margin-bottom:8px;">\${p.address || ''}</div>
            <button class="popup-btn" onclick="postMapMessage({ type: 'MAP_SELECT_EVENT', eventId: '\${p.id}' })">
              🔍 Xem trên Lịch trình
            </button>
          </div>
        \`);
    });

    // 2. Cắm Markers các điểm trong Giỏ chờ (Standby)
    standbyList.forEach((s) => {
      bounds.extend([s.lat, s.lng]);
      const standbyHtml = \`
        <div class="standby-pin" title="\${s.name} (Giỏ chờ)">
          <span>🛍️</span>
        </div>
      \`;
      const icon = L.divIcon({
        className: 'custom-standby-pin',
        html: standbyHtml,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
        popupAnchor: [0, -14]
      });

      const costStr = s.displayPrice;
      L.marker([s.lat, s.lng], { icon })
        .addTo(map)
        .bindPopup(\`
          <div class="popup-box">
            <div style="font-size:10px; font-weight:800; color:#B06000; text-transform:uppercase;">🛒 ĐANG TRONG GIỎ CHỜ</div>
            <div class="popup-title">\${s.name}</div>
            <div class="popup-cost">\${costStr}</div>
            <button class="popup-btn" style="background:#FBBC04; color:#202124;" onclick="postMapMessage({ type: 'MAP_ADD_PLACE', placeId: '\${s.id}' })">
              ➕ Đặt vào Lịch Ngày ${activeDay}
            </button>
          </div>
        \`, { autoPanPaddingTopLeft: [12, dayPlaces.length ? 72 : 12], autoPanPaddingBottomRight: [12, 12] });
    });

    // 3. Vẽ Polyline Lộ trình OSRM kết nối các điểm 1 -> 2 -> 3...
    if (dayPlaces.length >= 2) {
      const coords = dayPlaces.map(p => p.lng + ',' + p.lat).join(';');
      fetch('https://router.project-osrm.org/route/v1/driving/' + coords + '?overview=full&geometries=geojson')
        .then(res => res.json())
        .then(data => {
          if (data && data.routes && data.routes[0]) {
            const route = data.routes[0];
            L.geoJSON(route.geometry, {
              style: { color: '#1A73E8', weight: 5, opacity: 0.85, lineJoin: 'round' }
            }).addTo(map);

            const distKm = (route.distance / 1000).toFixed(1);
            const durMin = Math.round(route.duration / 60);
            const banner = document.getElementById('route-banner');
            const gmapsRouteUrl = 'https://www.google.com/maps/dir/' + dayPlaces.map(p => (p.lat && p.lng ? (p.lat + ',' + p.lng) : encodeURIComponent(p.title + ' ' + '${cityName}'))).join('/');
            if (banner) {
              banner.innerHTML = \`
                <div style="display:flex; align-items:center; gap:8px;">
                  <span style="font-size:16px;">🚗</span>
                  <span>Lộ trình Ngày ${activeDay}: <b>\${dayPlaces.length} điểm</b> · <b>~\${distKm} km</b> (~\${durMin} phút đi xe)</span>
                </div>
                <a href="\${gmapsRouteUrl}" target="_blank" style="color:#1A73E8; font-weight:800; text-decoration:none; font-size:11px;">
                  Mở Google Maps ↗
                </a>
              \`;
              banner.style.display = 'flex';
            }
          }
        })
        .catch(() => {
          const latlngs = dayPlaces.map(p => [p.lat, p.lng]);
          L.polyline(latlngs, { color: '#1A73E8', weight: 4, dashArray: '6, 8', opacity: 0.8 }).addTo(map);
          const gmapsRouteUrl = 'https://www.google.com/maps/dir/' + dayPlaces.map(p => (p.lat && p.lng ? (p.lat + ',' + p.lng) : encodeURIComponent(p.title + ' ' + '${cityName}'))).join('/');
          const banner = document.getElementById('route-banner');
          if (banner) {
            banner.innerHTML = \`
              <div style="display:flex; align-items:center; gap:8px;">
                <span style="font-size:16px;">🚗</span>
                <span>Lộ trình Ngày ${activeDay}: <b>\${dayPlaces.length} điểm</b></span>
              </div>
              <a href="\${gmapsRouteUrl}" target="_blank" style="color:#1A73E8; font-weight:800; text-decoration:none; font-size:11px;">
                Mở Google Maps ↗
              </a>
            \`;
            banner.style.display = 'flex';
          }
        });
    } else if (dayPlaces.length === 1) {
      const singleUrl = dayPlaces[0].lat && dayPlaces[0].lng
        ? 'https://www.google.com/maps/search/?api=1&query=' + dayPlaces[0].lat + ',' + dayPlaces[0].lng
        : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(dayPlaces[0].title + ' ' + '${cityName}');
      const banner = document.getElementById('route-banner');
      if (banner) {
        banner.innerHTML = \`
          <div style="display:flex; align-items:center; gap:6px;">
            <span>📍 Ngày ${activeDay} hiện có 1 điểm dừng: <b>\${dayPlaces[0].title}</b>.</span>
          </div>
          <a href="\${singleUrl}" target="_blank" style="color:#1A73E8; font-weight:800; text-decoration:none; font-size:11px;">
            Mở vị trí trên Google Maps ↗
          </a>
        \`;
        banner.style.display = 'flex';
      }
    }

    if (!savedView && bounds.isValid()) map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16, animate: false });
    map.on('moveend', () => postMapMessage({ type: 'MAP_VIEWPORT' }));
    postMapMessage({ type: 'MAP_VIEWPORT' });
  </script>
</body>
</html>`;
  }, [showRouteMap, currentDayEvents, standbyList, activeDay, centerLat, centerLng, cityName, mapViewports, mapViewKey]);

  const handleRouteMapMessage = (message: unknown) => {
    let data;
    try { data = typeof message === 'string' ? JSON.parse(message) : message; }
    catch { return; }
    if (data?.day !== activeDay) return;
    const view = data.viewport;
    if (view && Number.isFinite(view.lat) && Math.abs(view.lat) <= 90 && Number.isFinite(view.lng)
      && Number.isInteger(view.zoom) && view.zoom >= 0 && view.zoom <= 20) {
      mapViewports.current[mapViewKey] = { lat: view.lat, lng: view.lng, zoom: view.zoom };
    }
    if (data.type === 'MAP_ADD_PLACE') {
      const item = standbyList.find(place => place.id === data.placeId);
      if (item) addPlaceToCalendar(item);
    } else if (data.type === 'MAP_SELECT_EVENT' && typeof data.eventId === 'string') {
      setHighlightedEventId(data.eventId);
      setTimeout(() => setHighlightedEventId(null), 3000);
    }
  };

  useEffect(() => {
    if (!showRouteMap || Platform.OS !== 'web') return;
    const listener = (event: MessageEvent) => {
      if (event.source === mapFrameRef.current?.contentWindow) handleRouteMapMessage(event.data);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [showRouteMap, handleRouteMapMessage]);

  return (
    <View
      testID="google-calendar-workspace"
      style={{
        width: '100%',
        backgroundColor: WEB_THEME.card,
        borderRadius: 24,
        overflow: 'hidden',
        borderWidth: 1,
        borderColor: 'rgba(27,36,32,0.12)',
        boxShadow: '0 8px 32px rgba(0,0,0,0.06)' as any,
      }}
    >
      {/* ── TOP BAR: TIÊU ĐỀ & NÚT LƯU LỊCH TRÌNH ── */}
      <View
        style={{
          paddingHorizontal: isDesktop ? 20 : 14,
          paddingVertical: 12,
          backgroundColor: WEB_THEME.page,
          borderBottomWidth: 1,
          borderBottomColor: 'rgba(27,36,32,0.08)',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 12,
              backgroundColor: WEB_THEME.accent,
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Calendar size={18} color="#FFFFFF" />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: '#1B2420' }}>
              Không gian Lập lịch & Quản lý Ngân sách ViVu
            </Text>
            <Text style={{ fontSize: 11, color: '#5F6368' }}>
              {cityName} · {isUserPro
                ? (isDesktop ? 'Kéo thẻ để đổi giờ, kéo mép dưới để chỉnh thời lượng' : 'Kéo tay nắm để đổi giờ hoặc chạm Đổi giờ để nhập chính xác')
                : 'Lịch trình chế độ xem. Nâng cấp Gói PRO để chỉnh giờ hoạt động'}
            </Text>
          </View>
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {[
            { id: 'toggle-trip-actions', label: 'thao tác', visible: showTripActions, onPress: onToggleTripActions },
            { id: 'toggle-route-map', label: 'bản đồ', visible: showRouteMap, onPress: onToggleRouteMap },
            { id: 'toggle-calendar-timeline', label: 'lịch', visible: showTimeline, onPress: onToggleTimeline },
          ].map(({ id, label, visible, onPress }) => onPress && (
            <Pressable key={id} accessibilityRole="button" accessibilityState={{ expanded: visible }} testID={id} onPress={onPress}
              style={isDesktop ? undefined : { minHeight: 44, justifyContent: 'center' }}
              className="rounded-lg border border-brand-accent/30 bg-brand-accent/10 px-2.5 py-2">
              <Text className="text-xs font-bold text-brand-accent">{visible ? 'Ẩn ' : 'Hiện '}{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {/* Day Tabs Bar */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 16,
          paddingVertical: 10,
          backgroundColor: WEB_THEME.card,
          borderBottomWidth: 1,
          borderBottomColor: 'rgba(27,36,32,0.06)',
          gap: 8,
        }}
      >
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {isDetailPage && (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: wholeTripBudget }}
              onPress={() => setWholeTripBudget(true)}
              style={{ paddingHorizontal: 12, paddingVertical: 7, minHeight: isDesktop ? undefined : 44, justifyContent: 'center',
                borderRadius: 10, backgroundColor: wholeTripBudget ? WEB_THEME.accent : '#F1F3F4' }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: wholeTripBudget ? '#FFFFFF' : '#3C4043' }}>Cả chuyến</Text>
            </Pressable>
          )}
          {Array.from({ length: daysCount }, (_, i) => i + 1).map((dNum) => {
            const isActive = activeDay === dNum && !wholeTripBudget;
            const isHoveredTab = hoveredDayTab === dNum;
            const dayEvCount = events.filter((e) => e.dayNumber === dNum).length;

            return (
              <View
                key={dNum}
                testID={`tab-day-${dNum}`}
                // @ts-ignore
                data-day-tab={dNum}
                {...({ dataSet: { dayTab: String(dNum) } } as any)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  backgroundColor: isHoveredTab
                    ? 'rgba(26,115,232,0.2)'
                    : isActive
                    ? WEB_THEME.accent
                    : '#F1F3F4',
                  borderRadius: 10,
                  borderWidth: isHoveredTab ? 2 : 1,
                  borderStyle: isHoveredTab ? 'dashed' : 'solid',
                  borderColor: isHoveredTab || isActive ? WEB_THEME.accent : 'rgba(27,36,32,0.08)',
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingVertical: isDesktop ? 7 : 0,
                }}
              >
                <Pressable
                  testID={`tab-day-${dNum}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isActive }}
                  onPress={() => { setActiveDay(dNum); setWholeTripBudget(false); }}
                  style={{ cursor: 'pointer' as any, minHeight: isDesktop ? undefined : 44, justifyContent: 'center' }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '800',
                      color: isActive ? '#FFFFFF' : '#3C4043',
                    }}
                  >
                    Ngày {dNum} ({dayEvCount})
                  </Text>
                </Pressable>
              </View>
            );
          })}

          {!readOnly && (
            <Pressable
              testID="btn-add-day-workspace"
              accessibilityRole="button"
              disabled={addingDay || deletingDay}
              onPress={handleAddDay}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 10,
                backgroundColor: '#FFFFFF',
                borderWidth: 1,
                borderColor: '#1A73E8',
                borderStyle: 'dashed',
                cursor: 'pointer' as any,
              }}
            >
              <Plus size={12} color="#1A73E8" />
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#1A73E8' }}>{addingDay ? 'Đang thêm…' : 'Thêm ngày'}</Text>
            </Pressable>
          )}
          {!readOnly && !wholeTripBudget && daysCount > 1 && (!isDetailPage || (tripId && calendarDayIds?.[activeDay])) && (
            <Pressable
              testID="btn-delete-day-workspace"
              accessibilityRole="button"
              disabled={addingDay || deletingDay || calendarSaving}
              onPress={() => setDayToDelete({ day: activeDay, id: calendarDayIds?.[activeDay] })}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: isDesktop ? undefined : 44,
                paddingHorizontal: 12, borderRadius: 10, backgroundColor: '#FCE8E6' }}
            >
              <Trash2 size={12} color="#B3261E" />
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#B3261E' }}>Xóa ngày</Text>
            </Pressable>
          )}
        </ScrollView>
      </View>

      {isDetailPage && (
        <View testID="trip-budget-summary" style={{ padding: 12, gap: 10, backgroundColor: '#E8F3F7' }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F4C5C' }}>
                Ngân sách · {wholeTripBudget ? 'Cả chuyến' : 'Ngày ' + activeDay}
              </Text>
              <Pressable testID="budget-view-select" accessibilityRole="button" accessibilityState={{ expanded: showBudgetViews }}
                accessibilityLabel={'Hiển thị ngân sách · ' + budgetView.label}
                onPress={() => setShowBudgetViews(open => !open)}
                style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: '#FFFFFF', flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ color: '#0F4C5C', fontSize: 13, fontWeight: '700' }}>{budgetView.label}</Text>
                <ChevronDown size={14} color="#0F4C5C" />
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              {!wholeTripBudget && budgetView.key === 'planned' && canEditBudget !== false && (
                <Pressable accessibilityRole="button" onPress={openPlannedBudget}
                  style={{ padding: 7, borderRadius: 8, backgroundColor: WEB_THEME.accent }}>
                  <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>Nhập dự định</Text>
                </Pressable>
              )}
              {canEditBudget !== false && (
                <Pressable testID="btn-record-expense-header" accessibilityRole="button" onPress={() => openAddExpenseModal(activeDay)}
                  style={{ padding: 7, borderRadius: 8, backgroundColor: '#137333' }}>
                  <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>+ Ghi chi tiêu</Text>
                </Pressable>
              )}
              <Pressable testID="btn-open-expense-logs-header" accessibilityRole="button" onPress={() => { setDeleteExpenseError(''); setShowExpenseLogModal(true); }}
                style={{ padding: 7, borderRadius: 8, backgroundColor: '#FFFFFF' }}>
                <Text style={{ color: '#0F4C5C', fontSize: 12, fontWeight: '700' }}>Nhật ký ({expenseLogs.length})</Text>
              </Pressable>
            </View>
          </View>
          {showBudgetViews && (
            <View style={{ alignSelf: 'flex-start', minWidth: 158, padding: 4, borderRadius: 8, backgroundColor: '#FFFFFF' }}>
              {BUDGET_VIEWS.map(option => (
                <Pressable key={option.key} accessibilityRole="button" accessibilityState={{ selected: option.key === budgetView.key }}
                  onPress={() => { setBudgetView(option); setShowBudgetViews(false); }}
                  style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6, backgroundColor: option.key === budgetView.key ? '#E8F3F7' : '#FFFFFF' }}>
                  <Text style={{ color: '#0F4C5C', fontSize: 13, fontWeight: option.key === budgetView.key ? '800' : '600' }}>{option.label}</Text>
                </Pressable>
              ))}
            </View>
          )}
          <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>
            {[{ key: 'total', label: 'Tổng', ...budgetSummary }, ...budgetSummary.categories].map(row => {
              const planned = row.planned;
              const remaining = planned !== null ? planned - row.spent : null;
              const amount = budgetView.key === 'spent' ? row.spent : budgetView.key === 'remaining' ? remaining : planned;
              return (
                <View key={row.key} testID={'budget-category-' + row.key} style={{ minWidth: 136, padding: 10, borderRadius: 8, backgroundColor: '#FFFFFF', gap: 4 }}>
                  <Text style={{ color: '#0F4C5C', fontWeight: '700', fontSize: 13 }}>{row.label}</Text>
                  <Text style={{ fontSize: 17, fontWeight: '800', color: amount !== null && amount < 0 ? '#B91C1C' : '#0F4C5C' }}>
                    {amount === null ? '—' : formatPlaceCost(amount)}
                  </Text>
                </View>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* ── KHUNG CHÍNH SPLIT-VIEW (2 CỘT) ── */}
      <View
        style={{
          flexDirection: isDesktop ? 'row' : 'column',
          minHeight: isDesktop && (showTimeline || expandDetailMap && showRouteMap) ? 760 : undefined,
        }}
      >
        {showTripActions && tripActions && (
          <View testID="trip-action-panel" className="border-brand-line bg-brand-bgAlt/30" style={{
            width: isDesktop && (showRouteMap || showTimeline) ? 158 : undefined,
            padding: 12,
            borderRightWidth: isDesktop ? 1 : 0,
            borderBottomWidth: isDesktop ? 0 : 1,
          }}>
            {tripActions}
          </View>
        )}
        {/* ══════════════════════════════════════════════════════════ */}
        {/* CỘT TRÁI (LEFT PANEL): TABS NGÀY 1, 2, 3 + BẢN ĐỒ MAP     */}
        {/* ══════════════════════════════════════════════════════════ */}
        {showRouteMap && <View
          style={{
            flex: isDesktop ? 1.05 : undefined,
            width: isDesktop ? undefined : '100%',
            borderRightWidth: isDesktop ? 1 : 0,
            borderBottomWidth: isDesktop ? 0 : 1,
            borderRightColor: 'rgba(27,36,32,0.08)',
            borderBottomColor: 'rgba(27,36,32,0.08)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {/* Bản đồ Map View: Luôn hiển thị bản đồ trực quan Leaflet cả trên Web & Mobile Viewport */}
          <View
            testID="mobile-route-map-card"
            style={
              Platform.OS === 'web'
                ? {
                    width: '100%',
                    flexGrow: expandDetailMap ? 1 : undefined,
                    backgroundColor: WEB_THEME.page,
                  }
                : {
                    width: '100%',
                    position: 'relative',
                  }
            }
          >
            {Platform.OS === 'web' ? (
              <>
                {/* Thanh tóm tắt lộ trình ngày */}
                <View
                  style={{
                    backgroundColor: WEB_THEME.card,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderBottomWidth: 1,
                    borderBottomColor: 'rgba(27,36,32,0.08)',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                    <Car size={14} color={WEB_THEME.accent} />
                    <Text numberOfLines={1} style={{ fontSize: 11.5, fontWeight: '800', color: '#1B2420', flex: 1 }}>
                      🚗 Lộ trình Ngày {activeDay}: {currentDayEvents.length} điểm
                    </Text>
                  </View>
                  {currentDayEvents.length > 0 && (
                    <Pressable
                      testID="btn-open-day-route-google-maps"
                      onPress={handleOpenGoogleMapsRoute}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: WEB_THEME.accent,
                        cursor: 'pointer' as any,
                      }}
                    >
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#FFFFFF' }}>
                        Mở Google Maps ↗
                      </Text>
                    </Pressable>
                  )}
                </View>

                <iframe
                  ref={mapFrameRef}
                  title="Bản đồ lộ trình ViVu"
                  srcDoc={mapIframeHTML}
                  style={{
                    width: '100%',
                    flex: expandDetailMap ? 1 : undefined,
                    minHeight: expandDetailMap ? 540 : undefined,
                    height: expandDetailMap ? undefined : isDesktop && !showTimeline ? 540 : windowWidth < 640 ? 260 : 320,
                    border: 'none',
                    display: 'block',
                  }}
                />

                <View
                  style={{
                    backgroundColor: WEB_THEME.card,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderBottomWidth: 1,
                    borderBottomColor: 'rgba(27,36,32,0.08)',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#1A73E8' }} />
                    <Text style={{ fontSize: 9.5, fontWeight: '700', color: '#202124' }}>
                      Điểm Ngày {activeDay} ({currentDayEvents.length})
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#FBBC04' }} />
                    <Text style={{ fontSize: 9.5, fontWeight: '700', color: '#202124' }}>
                      Giỏ chờ ({standbyList.length})
                    </Text>
                  </View>
                </View>

              </>
            ) : (
              /* Mobile Native Route & Map Explorer Card: Hiển thị đẹp mắt trên Android APK / iOS */
              <View
                style={{
                  width: '100%',
                  backgroundColor: '#FFFFFF',
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: '#E2E8F0',
                  padding: 14,
                  marginBottom: 10,
                  gap: 10,
                }}
              >
                {/* Header card: Thanh tiêu đề lộ trình ngày & nút mở Google Maps */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                    <Car size={18} color="#1A73E8" />
                    <Text numberOfLines={1} style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A', flex: 1 }}>
                      🗺️ Lộ trình Ngày {activeDay} ({currentDayEvents.length} điểm)
                    </Text>
                  </View>
                  {currentDayEvents.length > 0 && (
                    <Pressable
                      testID="btn-open-day-route-google-maps"
                      onPress={handleOpenGoogleMapsRoute}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: '#1A73E8',
                      }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>
                        Mở Google Maps ↗
                      </Text>
                    </Pressable>
                  )}
                </View>

                {/* WebView Map hiển thị bản đồ trực tiếp trên Mobile Native */}
                {WebView ? (
                  <View style={{ width: '100%', height: windowWidth < 640 ? 280 : 340, borderRadius: 14, overflow: 'hidden', backgroundColor: '#F8F9FA' }}>
                    <WebView
                      originWhitelist={['*']}
                      source={{ html: mapIframeHTML }}
                      onMessage={(event: { nativeEvent: { data: string } }) => handleRouteMapMessage(event.nativeEvent.data)}
                      style={{ flex: 1, backgroundColor: '#F8F9FA' }}
                      javaScriptEnabled={true}
                      domStorageEnabled={true}
                      startInLoadingState={true}
                      nestedScrollEnabled={true}
                      scalesPageToFit={true}
                    />
                  </View>
                ) : null}

                {/* Thông báo hướng dẫn nếu ngày chưa có điểm nào */}
                {currentDayEvents.length === 0 && (
                  <View
                    style={{
                      backgroundColor: '#F8FAFC',
                      padding: 12,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      alignItems: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 12, color: '#64748B', textAlign: 'center', lineHeight: 18 }}>
                      💡 Ngày {activeDay} chưa có địa điểm nào trên lịch trình. Hãy thêm địa điểm từ giỏ chờ để bắt đầu khám phá lộ trình!
                    </Text>
                  </View>
                )}

                {/* Danh sách các điểm dừng trong ngày */}
                {currentDayEvents.length > 0 && (
                  <View style={{ gap: 8, marginTop: 4 }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                      Các chặng dừng chân trong ngày:
                    </Text>
                    {currentDayEvents.map((event, idx) => {
                      const startTime = formatCalendarTime(eventStart(event));
                      const endTime = formatCalendarTime(Math.min(MINUTES_PER_DAY, eventStart(event) + event.durationMinutes));

                      return (
                        <View
                          key={event.id || idx}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            backgroundColor: '#F8FAFC',
                            padding: 10,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                            gap: 10,
                          }}
                        >
                          {/* Huy hiệu số thứ tự */}
                          <View
                            style={{
                              width: 24,
                              height: 24,
                              borderRadius: 12,
                              backgroundColor: '#1A73E8',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>
                              {idx + 1}
                            </Text>
                          </View>

                          {/* Thông tin chặng */}
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '700', color: '#0F172A' }}>
                              {event.title}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                              ⏰ {startTime} - {endTime} {event.address ? `• 📍 ${event.address}` : ''}
                            </Text>
                          </View>

                          {/* Nút chỉ đường 1 chạm */}
                          <Pressable
                            onPress={() => handleOpenSinglePlaceMap(event)}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 3,
                              backgroundColor: '#EFF6FF',
                              paddingHorizontal: 8,
                              paddingVertical: 6,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: '#BFDBFE',
                            }}
                          >
                            <MapPin size={12} color="#1A73E8" />
                            <Text style={{ fontSize: 11, fontWeight: '700', color: '#1A73E8' }}>
                              Chỉ đường
                            </Text>
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            )}
          </View>

          {/* Khối Địa điểm chờ xếp ở Cột Trái */}
          {!isDetailPage && <View
            testID="cart-dropzone-left"
            // @ts-ignore
            data-cart-dropzone="true"
            {...({ dataSet: { cartDropzone: 'true' } } as any)}
            style={{
              padding: 12,
              backgroundColor: hoveredCartZone ? 'rgba(251,188,4,0.15)' : '#FFFFFF',
              borderTopWidth: 1,
              borderTopColor: 'rgba(27,36,32,0.08)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              minHeight: 260,
              maxHeight: isDesktop ? 440 : undefined,
            }}
          >
            {pointerDrag?.type === 'event' && (
              <View
                style={{
                  backgroundColor: hoveredCartZone ? '#FEF3C7' : '#FFFBEB',
                  borderColor: hoveredCartZone ? '#D97706' : '#F59E0B',
                  borderWidth: 2,
                  borderStyle: 'dashed',
                  borderRadius: 10,
                  padding: 10,
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <ShoppingBag size={18} color="#D97706" />
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#B45309' }}>
                  📥 Thả vào đây để đưa về Giỏ chờ
                </Text>
                <Text style={{ fontSize: 10, color: '#92400E' }}>
                  (Để đổi sang ngày khác hoặc xếp lại)
                </Text>
              </View>
            )}

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <ShoppingBag size={15} color="#B06000" />
                <Text style={{ fontSize: 13, fontWeight: '800', color: '#1B2420' }}>
                  Địa điểm chờ xếp ({standbyList.length} điểm)
                </Text>
              </View>

              {standbyList.length > 0 && !readOnly && (
                <Pressable
                  testID="btn-ai-optimize-schedule-left"
                  onPress={handleAiOptimizeSchedule}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    paddingVertical: 5,
                    paddingHorizontal: 10,
                    borderRadius: 9,
                    backgroundColor: '#F3E8FD',
                    borderWidth: 1,
                    borderColor: '#8430CE',
                    cursor: 'pointer' as any,
                  }}
                >
                  <Sparkles size={12} color="#8430CE" />
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#8430CE' }}>
                    Xếp nhanh theo khoảng cách
                  </Text>
                </Pressable>
              )}

              {!readOnly && !isDetailPage && !onBackToCollecting && (
                <Pressable
                  testID="btn-open-cart-add-options-left"
                  onPress={handleLoadMoreStandbyPlaces}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingVertical: 5,
                    paddingHorizontal: 9,
                    borderRadius: 9,
                    backgroundColor: '#E8F0FE',
                    borderWidth: 1,
                    borderColor: '#1A73E8',
                    cursor: 'pointer' as any,
                  }}
                >
                  <MapPin size={12} color="#1A73E8" />
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#1A73E8' }}>
                    🗺️ Thêm từ Live Map
                  </Text>
                </Pressable>
              )}
            </View>

            {standbyList.length === 0 ? (
              <View
                style={{
                  paddingVertical: 20,
                  paddingHorizontal: 14,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: 1,
                  borderStyle: 'dashed',
                  borderColor: 'rgba(27,36,32,0.15)',
                  borderRadius: 12,
                  backgroundColor: '#FAFAFA',
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1B2420', textAlign: 'center' }}>
                  🎉 Toàn bộ địa điểm đã được xếp vào Lịch trình!
                </Text>
                <Text style={{ fontSize: 11, color: '#5F6368', textAlign: 'center' }}>
                  Kéo thẻ từ lịch trình thả về đây nếu bạn muốn chuyển lại giỏ chờ.
                </Text>
                {!readOnly && !isDetailPage && !onBackToCollecting && (
                  <Pressable
                    testID="btn-open-cart-add-options-empty"
                    onPress={handleLoadMoreStandbyPlaces}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      paddingVertical: 6,
                      paddingHorizontal: 12,
                      borderRadius: 8,
                      backgroundColor: '#0f4c5c',
                      cursor: 'pointer' as any,
                    }}
                  >
                    <MapPin size={13} color="#FFFFFF" />
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>
                      🗺️ Mở Live Map nhặt thêm điểm
                    </Text>
                  </Pressable>
                )}
              </View>
            ) : (
              <ScrollView
                style={{ flex: 1, maxHeight: 350 }}
                showsVerticalScrollIndicator={true}
                contentContainerStyle={{ gap: 8, paddingBottom: 4 }}
              >
                <Text style={{ fontSize: 11, color: '#5F6368', fontStyle: 'italic', marginBottom: 2 }}>
                  👉 Kéo thẻ sang khung giờ bên phải hoặc bấm "+ Ngày {activeDay}" để đưa vào lịch:
                </Text>
                {standbyList.map((item) => {
                  const colors = CATEGORY_COLORS[item.category] || CATEGORY_COLORS.default;
                  return (
                    <View
                      key={`left-standby-${item.id}`}
                      testID={`standby-left-chip-${item.id}`}
                      // @ts-ignore
                      onPointerDown={(e: any) => {
                        if (e?.target?.closest?.('button, [role="button"], a')) return;
                        handleStartPointerDrag(item, 'standby', e);
                      }}
                      style={{
                        backgroundColor: '#FFFFFF',
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: 'rgba(27,36,32,0.12)',
                        padding: 10,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        boxShadow: '0 1px 4px rgba(0,0,0,0.04)' as any,
                        cursor: 'grab' as any,
                      }}
                    >
                      <View style={{ flex: 1, gap: 3 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <View
                            style={{
                              paddingHorizontal: 6,
                              paddingVertical: 1,
                              borderRadius: 5,
                              backgroundColor: colors.bg,
                              borderWidth: 1,
                              borderColor: colors.border,
                            }}
                          >
                            <Text style={{ fontSize: 9, fontWeight: '800', color: colors.text }}>
                              {CATEGORY_NAMES_VI[item.category] || item.category || 'Địa điểm'}
                            </Text>
                          </View>
                          {Boolean(item.partner_id || item.is_pro_partner || item.is_partner || (item.i18n as any)?.is_pro_partner || (item.i18n as any)?.partner_id) && (
                            <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, borderWidth: 1, borderColor: '#F59E0B' }}>
                              <Text style={{ fontSize: 9, fontWeight: '800', color: '#B45309' }}>Dữ liệu Pro</Text>
                            </View>
                          )}
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#137333' }}>
                            {formatPlacePrice({ estimated_cost: item.cost, original_price: item.original_price, i18n: item.i18n })}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#1B2420' }} numberOfLines={1}>
                          {item.name}
                        </Text>
                        {item.address && (
                          <Text style={{ fontSize: 10, color: '#5F6368' }} numberOfLines={1}>
                            📍 {item.address}
                          </Text>
                        )}
                      </View>

                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        {!readOnly && (
                          <Pressable
                            testID={`btn-quick-add-${item.id}`}
                            onPress={() => handleQuickAddPress(item)}
                            style={{
                              paddingHorizontal: 9,
                              paddingVertical: 6,
                              borderRadius: 8,
                              backgroundColor: selectedTargetHour !== null ? '#1A73E8' : '#E8F0FE',
                              borderWidth: 1,
                              borderColor: '#1A73E8',
                              cursor: 'pointer' as any,
                            }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '800', color: selectedTargetHour !== null ? '#FFFFFF' : '#1A73E8' }}>
                              {selectedTargetHour !== null
                                ? `+ Gán ${selectedTargetHour < 10 ? '0' + selectedTargetHour : selectedTargetHour}:00`
                                : `+ Ngày ${activeDay}`}
                            </Text>
                          </Pressable>
                        )}
                        {isDesktop && (
                          <View
                            // @ts-ignore
                            onPointerDown={(e: any) => {
                              e?.stopPropagation?.();
                              handleStartPointerDrag(item, 'standby', e);
                            }}
                            style={{
                              padding: 4,
                              cursor: 'grab' as any,
                              touchAction: 'none' as any,
                            }}
                          >
                            <GripVertical size={16} color="#80868B" />
                          </View>
                        )}
                      </View>
                    </View>
                  );
                })}
              </ScrollView>
            )}
          </View>}
        </View>}

        {/* ══════════════════════════════════════════════════════════ */}
        {/* CỘT PHẢI (RIGHT PANEL): LỊCH TRỰC QUAN VIVU + BUDGET     */}
        {/* ══════════════════════════════════════════════════════════ */}
        <View
          testID="trip-timeline-panel"
          style={{
            flex: isDesktop ? 1.25 : undefined,
            width: isDesktop ? undefined : '100%',
            display: showTimeline ? 'flex' : 'none',
            flexDirection: 'column',
            backgroundColor: '#FFFFFF',
          }}
        >
          {/* ──────────────────────────────────────────────────────── */}
          {/* Ô TRÊN (TOP BOX): LỊCH TRÌNH CHI TIẾT VIVU             */}
          {/* ──────────────────────────────────────────────────────── */}
          <View
            style={{
              flex: 1,
              borderBottomWidth: 2,
              borderBottomColor: 'rgba(27,36,32,0.12)',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 410,
            }}
          >
            {/* Header Lịch trình */}
            <View
              style={{
                paddingHorizontal: 16,
                paddingVertical: 12,
                backgroundColor: '#FAFAFA',
                borderBottomWidth: 1,
                borderBottomColor: 'rgba(27,36,32,0.06)',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                justifyContent: 'space-between',
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Clock size={16} color="#1A73E8" />
                <Text style={{ fontSize: 14 + textOffset, fontWeight: '800', color: '#202124' }}>
                  {timelineDays.length > 1 ? 'Lịch trình cả chuyến' : `Lịch trình chi tiết · Ngày ${activeDay}`}
                </Text>
              </View>

              {isDetailPage && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#5F6368', marginRight: 3 }}>Cỡ chữ</Text>
                  {CALENDAR_TEXT_SIZES.map(({ label }, index) => (
                    <Pressable key={label} accessibilityRole="button" accessibilityLabel={'Cỡ chữ lịch · ' + label}
                      accessibilityState={{ selected: calendarTextSize === index }} onPress={() => setCalendarTextSize(index)}
                      style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 6, backgroundColor: calendarTextSize === index ? '#DCEBFF' : '#F1F3F4' }}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#0F4C5C' }}>{label}</Text>
                    </Pressable>
                  ))}
                </View>
              )}

              {selectedPlaceToPlace && (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    backgroundColor: '#E8F0FE',
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    borderRadius: 8,
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#1A73E8' }}>
                    Đang chọn: "{selectedPlaceToPlace.name}" → Bấm vào khung giờ bên dưới để đặt
                  </Text>
                  <Pressable onPress={() => setSelectedPlaceToPlace(null)} style={{ padding: 2 }}>
                    <X size={12} color="#1A73E8" />
                  </Pressable>
                </View>
              )}
            </View>

            {/* Thanh lọc khung giờ nhanh cho Mobile */}
            {!isDesktop && (
              <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingVertical: 8 }}>
                {[{ list: false, label: 'Lịch giờ' }, { list: true, label: 'Danh sách' }].map(option => (
                  <Pressable key={option.label} accessibilityRole="button" accessibilityState={{ selected: mobileAgenda === option.list }}
                    onPress={() => setMobileAgenda(option.list)}
                    style={{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 9,
                      backgroundColor: mobileAgenda === option.list ? WEB_THEME.primary : '#F1F3F4' }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: mobileAgenda === option.list ? '#FFFFFF' : '#3C4043' }}>{option.label}</Text>
                  </Pressable>
                ))}
              </View>
            )}
            {!isDesktop && !mobileAgenda && (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingHorizontal: 14,
                  paddingBottom: 8,
                  flexWrap: 'wrap',
                }}
              >
                {[
                  { key: 'all', label: 'Cả ngày' },
                  { key: 'morning', label: 'Sáng' },
                  { key: 'afternoon', label: 'Chiều' },
                  { key: 'evening', label: 'Tối' },
                ].map((tab) => {
                  const isSelected = mobileTimeFilter === tab.key;
                  return (
                    <Pressable
                      key={tab.key}
                      testID={`filter-tab-${tab.key}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected }}
                      onPress={() => setMobileTimeFilter(tab.key as any)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        minHeight: 44,
                        justifyContent: 'center',
                        borderRadius: 16,
                        backgroundColor: isSelected ? '#1A73E8' : '#F1F3F4',
                        borderWidth: 1,
                        borderColor: isSelected ? '#1A73E8' : 'rgba(0,0,0,0.06)',
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: isSelected ? '800' : '600',
                          color: isSelected ? '#FFFFFF' : '#5F6368',
                        }}
                      >
                        {tab.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {/* Timeline: trục tung theo phút, thẻ trùng giờ chia cột */}
            {timelineDays.length > 1 && (
              <View style={{ marginHorizontal: 14, paddingLeft: TIMELINE_GUTTER, flexDirection: 'row' }}>
                {timelineDays.map((day, index) => (
                  <Text key={day} numberOfLines={1} style={{ flex: 1, textAlign: 'center', fontSize: 11 + textOffset, fontWeight: '800', color: '#0F4C5C', paddingVertical: 6,
                    backgroundColor: index % 2 ? '#F5F9FB' : '#E8F3F7', borderLeftWidth: 1, borderColor: '#B7CDD5' }}>
                    Ngày {day}
                  </Text>
                ))}
              </View>
            )}
            {!isDesktop && mobileAgenda ? (
              <View testID="calendar-mobile-agenda" style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 8 }}>
                {currentDayEvents.length === 0 && <Text style={{ paddingVertical: 12, color: '#5F6368' }}>Ngày này chưa có hoạt động.</Text>}
                {currentDayEvents.map(event => {
                  const colors = CATEGORY_COLORS[event.category] || CATEGORY_COLORS.default;
                  const canOpen = (!readOnly && !getLockUser(event)) || canEditBudget !== false;
                  return (
                    <View key={event.id} style={{ minHeight: 60, paddingLeft: 12, paddingRight: 6, paddingVertical: 6,
                      flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 8,
                      borderLeftWidth: 3, borderLeftColor: colors.border, backgroundColor: colors.bg }}>
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text style={{ fontSize: 14 + textOffset, fontWeight: '800', color: '#1B2420' }}>{event.title}</Text>
                        <Text style={{ fontSize: 12 + textOffset, color: colors.text }}>
                          {formatCalendarTime(eventStart(event))} – {formatCalendarTime(Math.min(MINUTES_PER_DAY, eventStart(event) + event.durationMinutes))}
                        </Text>
                      </View>
                      {canOpen && <Pressable onPress={() => openMoveDialog(event)} accessibilityRole="button"
                        accessibilityLabel={'Mở tùy chọn ' + event.title} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
                        <Clock size={18} color={colors.text} />
                      </Pressable>}
                    </View>
                  );
                })}
              </View>
            ) : <ScrollView
              ref={timelineScroll}
              testID="calendar-time-grid"
              nestedScrollEnabled
              scrollEnabled={Platform.OS === 'web' || pointerDrag?.pointerId !== -1}
              scrollEventThrottle={16}
              onScroll={event => { timelineOffset.current = event.nativeEvent.contentOffset.y; }}
              persistentScrollbar={Platform.OS === 'android'}
              style={{ maxHeight: isDesktop ? 520 : 480, marginHorizontal: 14 }}
              contentContainerStyle={{ paddingBottom: 18 }}
            >
              <View testID="calendar-grid-container" {...({ dataSet: { timelineDays: timelineDays.join(',') } } as any)}
                style={{ height: (lastTimelineMinute - firstTimelineMinute) * PIXELS_PER_MINUTE }}>
                {displayedHours.map(hour => (
                  <View key={hour} testID={'calendar-hour-row-' + hour}
                    style={{ height: 60 * PIXELS_PER_MINUTE, flexDirection: 'row', borderTopWidth: 1, borderColor: '#E5E7EB' }}>
                    <Text style={{ width: TIMELINE_GUTTER, paddingTop: 4, fontSize: 11 + textOffset, color: '#5F6368' }}>
                      {formatCalendarTime(hour * 60)}
                    </Text>
                    {timelineDays.map((day, dayIndex) => (
                      <View key={day} style={{ flex: 1, borderLeftWidth: 1, borderColor: timelineDays.length > 1 ? '#B7CDD5' : '#E5E7EB',
                        backgroundColor: dayIndex % 2 ? '#F5F9FB' : '#FFFFFF' }}>
                        {[0, 30].map(half => {
                          const minute = hour * 60 + half;
                          const occupied = occupiedSlots.has(`${day}-${minute}`);
                          const selected = !isDetailPage && selectedTargetHour === hour;
                          return (
                            <Pressable key={half} testID={'calendar-slot-' + day + '-' + minute} accessibilityRole="button"
                              accessibilityLabel={'Thêm hoạt động · Ngày ' + day + ' · ' + formatCalendarTime(minute)}
                              disabled={readOnly || !isUserPro || occupied}
                              onPress={() => {
                                if (selectedPlaceToPlace) {
                                  const added = addPlaceToCalendar(selectedPlaceToPlace, minute, true, day);
                                  if (added) showToast('✓ Đã xếp "' + added.title + '" lúc ' + formatCalendarTime(eventStart(added)) + '!');
                                } else if (onOpenManualAdd || onBackToCollecting) {
                                  setAddActivitySlot({ day, minute });
                                } else {
                                  setSelectedTargetHour(previous => previous === hour ? null : hour);
                                }
                              }}
                              style={{ flex: 1, borderTopWidth: half > 0 ? 1 : 0, borderColor: '#EDF0F2', backgroundColor: selected ? '#E8F0FE' : 'transparent' }} />
                          );
                        })}
                      </View>
                    ))}
                  </View>
                ))}

                <View pointerEvents="box-none" style={{ position: 'absolute', left: TIMELINE_GUTTER, top: 0, right: 0, bottom: 0 }}>
                  {timelineTiles.map(({ event, start, end, lane, laneCount, dayIndex }) => {
                    const colors = CATEGORY_COLORS[event.category] || CATEGORY_COLORS.default;
                    const resizing = pointerDrag?.type === 'resize' && pointerDrag.id === event.id && hoveredMinute !== null;
                    const height = ((resizing ? hoveredMinute : end) - start) * PIXELS_PER_MINUTE;
                    const startTime = formatCalendarTime(eventStart(event));
                    const endTime = formatCalendarTime(resizing ? hoveredMinute : Math.min(MINUTES_PER_DAY, eventStart(event) + event.durationMinutes));
                    const lockUserId = getLockUser(event);
                    const lockName = lockUserId && (onlineMembersRef.current?.find((member) => member.user_id === lockUserId)?.display_name || 'Thành viên');
                    const canMove = !readOnly && isUserPro && !lockUserId;
                    const canTouchDrag = canMove && !isDesktop && height >= 44 && laneCount < 3;
                    const canOpenActions = (!readOnly && !lockUserId) || (canEditBudget !== false && height < 58);
                    const showMoveLabel = canMove && laneCount < (isDesktop ? 3 : 2) && height >= 24;
                    const expense = eventExpenseMap[event.id];
                    const highlighted = highlightedEventId === event.id;

                    return (
                      <View
                        key={event.id}
                        testID={'calendar-event-card-' + event.id}
                        // @ts-ignore react-native-web pointer events
                        onPointerDown={(pointer: React.PointerEvent<HTMLElement>) => {
                          if ((pointer.target as HTMLElement).closest?.('button, [role="button"], a')) return;
                          handleStartPointerDrag(event, 'event', pointer);
                        }}
                        style={{
                          position: 'absolute',
                          top: (start - firstTimelineMinute) * PIXELS_PER_MINUTE,
                          left: (dayIndex + lane / laneCount) * 100 / timelineDays.length + '%',
                          width: 100 / (laneCount * timelineDays.length) + '%',
                          height,
                          paddingRight: 3,
                          cursor: canMove && isDesktop ? 'grab' : 'default',
                        } as any}
                      >
                        <View style={{
                          flex: 1, minWidth: 0, backgroundColor: colors.bg, borderRadius: 7,
                          borderLeftWidth: 3, borderLeftColor: colors.border, overflow: 'hidden',
                          paddingHorizontal: 5,
                          borderWidth: highlighted ? 2 : 0, borderColor: '#1A73E8',
                        }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 18,
                            paddingRight: (canTouchDrag ? 44 : 0) + (canOpenActions ? (showMoveLabel ? 52 + textOffset * 3 : 13) : 0) }}>
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12 + textOffset, fontWeight: '800', color: '#1B2420' }}>
                              {event.title}
                            </Text>
                            {lockName && (
                              <View testID={'lock-badge-' + event.id} accessible accessibilityLabel={lockName + ' đang giữ'}>
                                <Lock size={12} color="#B45309" />
                              </View>
                            )}
                            {Boolean(event.partner_id || event.is_pro_partner || event.is_partner) && laneCount < 3 && height >= 30 && (
                              <Text style={{ color: '#B45309', fontSize: 9 + textOffset, fontWeight: '700' }}>Pro</Text>
                            )}
                          </View>
                          <Text numberOfLines={1} style={{ fontSize: 10 + textOffset, color: colors.text, fontWeight: '600' }}>
                            {startTime} – {endTime} · {formatPlaceCost(event.cost)}
                          </Text>
                          {height >= 58 && canEditBudget !== false && (
                            <Pressable
                              accessibilityRole="button"
                              testID={(expense ? 'btn-edit-expense-ev-' : 'btn-record-expense-ev-') + event.id}
                              onPress={() => expense ? openEditExpenseLog(expense.logs[0]) : openAddExpenseModal(event.dayNumber, event.id)}
                              style={{ alignSelf: 'flex-start', paddingVertical: 3 }}
                            >
                              <Text numberOfLines={1} style={{ color: '#1A73E8', fontWeight: '700', fontSize: 10 + textOffset }}>
                                {expense ? 'Đã chi ' + expense.total.toLocaleString('vi-VN') + 'đ' : '+ Ghi tiền'}
                              </Text>
                            </Pressable>
                          )}
                        </View>
                        {canOpenActions && (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={(canMove ? 'Đổi giờ ' : 'Mở tùy chọn ') + event.title}
                            testID={'btn-pick-hour-' + event.id}
                            onPress={() => openMoveDialog(event)}
                            hitSlop={height < 20 ? { top: 3, bottom: 3, left: 2, right: 2 } : undefined}
                            style={{ position: 'absolute', top: 0, right: canTouchDrag ? 49 : 5, height: Math.min(isDesktop ? 20 : 36, height),
                              paddingHorizontal: 3, backgroundColor: colors.bg, flexDirection: 'row', alignItems: 'center', gap: 2 }}
                          >
                            {canMove ? <Clock size={12} color={colors.text} /> : <Ellipsis size={12} color={colors.text} />}
                            {showMoveLabel && (
                              <Text style={{ color: colors.text, fontSize: 10 + textOffset, fontWeight: '800' }}>Đổi giờ</Text>
                            )}
                          </Pressable>
                        )}
                        {canTouchDrag && <CalendarDragHandle id={event.id} name={event.title} color={colors.text}
                          onWebStart={pointer => {
                            pointer.stopPropagation();
                            handleStartPointerDrag(event, 'event', pointer, true);
                          }}
                          onNativeStart={(x, y) => startNativeDrag(event, x, y)}
                          onNativeMove={moveNativeDrag}
                          onNativeEnd={finishNativeDrag} />}
                        {canMove && isDesktop && (
                          <View
                            testID={'resize-event-' + event.id}
                            // @ts-ignore react-native-web pointer events
                            onPointerDown={(pointer: React.PointerEvent<HTMLElement>) => {
                              pointer.stopPropagation();
                              handleStartPointerDrag(event, 'resize', pointer);
                            }}
                            style={{ position: 'absolute', left: 5, right: 6, bottom: 0, height: Math.min(7, height),
                              alignItems: 'center', justifyContent: 'center', cursor: 'ns-resize' } as any}
                          >
                            <View pointerEvents="none" style={{ width: 20, height: 2, backgroundColor: colors.border, borderRadius: 2 }} />
                          </View>
                        )}
                      </View>
                    );
                  })}
                  {hoveredMinute !== null && (
                    <View pointerEvents="none" style={{
                      position: 'absolute', top: (hoveredMinute - firstTimelineMinute) * PIXELS_PER_MINUTE,
                      left: 0, right: 0, height: 2, backgroundColor: '#1A73E8',
                    }}>
                      {pointerDrag?.pointerId === -1 && <Text style={{ position: 'absolute', right: 0, bottom: 2, backgroundColor: '#1A73E8',
                        color: '#FFFFFF', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, fontWeight: '700' }}>
                        {formatCalendarTime(hoveredMinute)}
                      </Text>}
                    </View>
                  )}
                </View>
              </View>
            </ScrollView>}

          </View>

          {/* ──────────────────────────────────────────────────────── */}
          {/* Ô DƯỚI (BOTTOM BOX): STANDBY CART TRAY + BẢNG NGÂN SÁCH   */}
          {/* ──────────────────────────────────────────────────────── */}
          <View
            style={{
              padding: 16,
              backgroundColor: '#FAFAFA',
              gap: 14,
            }}
          >
            {/* 1. KHAY GIỎ HÀNG CHỜ XẾP LỊCH (STANDBY CART TRAY) */}
            {!isUserPro ? (
              /* KHAY GIỎ HÀNG BỊ KHÓA CHO USER THƯỜNG (GÓI PRO 🔒) */
              <View
                testID="cart-locked-pro-box"
                style={{
                  backgroundColor: '#FFFFFF',
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: '#F5D599',
                  padding: 14,
                  gap: 10,
                  boxShadow: '0 2px 8px rgba(0,0,0,0.03)' as any,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <ShoppingBag size={15} color="#B06000" />
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#1B2420' }}>
                      Khay Giỏ Hàng Chờ Xếp Lịch
                    </Text>
                    <View
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 8,
                        backgroundColor: '#FFF2E0',
                        borderWidth: 1,
                        borderColor: '#D4A017',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <Lock size={10} color="#B06000" />
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#B06000' }}>
                        GÓI PRO 🔒
                      </Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Pressable
                      testID="btn-upgrade-pro-cart"
                      onPress={onUpgradePro}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        backgroundColor: '#D4A017',
                        paddingVertical: 5,
                        paddingHorizontal: 11,
                        borderRadius: 8,
                        cursor: 'pointer' as any,
                      }}
                    >
                      <Crown size={11} color="#FFFFFF" />
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>Mở khóa PRO</Text>
                    </Pressable>
                  </View>
                </View>

                <Text style={{ fontSize: 12, color: '#5F6368', lineHeight: 18 }}>
                  Tính năng Khay Giỏ Hàng và kéo thả địa điểm chờ là đặc quyền của <Text style={{ fontWeight: '700', color: '#B06000' }}>Gói PRO</Text>. Chuyến đi tạo nhanh 1-Click đã được AI tối ưu toàn bộ các hoạt động. Vui lòng nâng cấp lên Gói PRO để tự tay sắp xếp và kéo thả các địa điểm trên bản đồ.
                </Text>
              </View>
            ) : isDetailPage && !showCartInDetail ? (
              <View
                style={{
                  backgroundColor: '#FFFFFF',
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: 'rgba(27,36,32,0.1)',
                  paddingVertical: 10,
                  paddingHorizontal: 14,
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  gap: 8,
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.03)' as any,
                }}
              >
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, flexShrink: 1, maxWidth: '100%' }}>
                  <Text style={{ fontSize: 14 }}>🗺️</Text>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#1B2420', flexShrink: 1 }}>
                    Lịch trình hoàn chỉnh · {events.length} hoạt động
                  </Text>
                  {standbyList.length > 0 && (
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                        borderRadius: 8,
                        backgroundColor: '#FEF7E0',
                        borderWidth: 1,
                        borderColor: '#B06000',
                      }}
                    >
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#B06000' }}>
                        Còn {standbyList.length} điểm trong giỏ
                      </Text>
                    </View>
                  )}
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: '100%' }}>
                  <Pressable
                    testID="btn-open-standby-detail"
                    onPress={() => setShowCartInDetail(true)}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      minHeight: 44,
                      flexShrink: 1,
                      paddingVertical: 6,
                      paddingHorizontal: 12,
                      borderRadius: 10,
                      backgroundColor: '#E8F0FE',
                      borderWidth: 1,
                      borderColor: '#1A73E8',
                      cursor: 'pointer' as any,
                    }}
                  >
                    <ShoppingBag size={13} color="#1A73E8" />
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#1A73E8', flexShrink: 1 }}>
                      {standbyList.length > 0 ? `Xem khay giỏ chờ (${standbyList.length})` : '🔍 Mở khay giỏ hàng'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              /* 1. KHAY GIỎ HÀNG CHỜ XẾP LỊCH CHO THÀNH VIÊN PRO */
              <View
                testID="cart-dropzone"
                // @ts-ignore
                data-cart-dropzone="true"
                {...({ dataSet: { cartDropzone: 'true' } } as any)}
                style={{
                  backgroundColor: hoveredCartZone ? 'rgba(251,188,4,0.15)' : '#FFFFFF',
                  borderRadius: 16,
                  borderWidth: hoveredCartZone ? 2 : 1,
                  borderStyle: hoveredCartZone ? 'dashed' : 'solid',
                  borderColor: hoveredCartZone ? '#FBBC04' : 'rgba(27,36,32,0.12)',
                  padding: 12,
                  gap: 10,
                  boxShadow: '0 2px 8px rgba(0,0,0,0.04)' as any,
                  transition: 'background-color 0.15s ease',
                } as any}
              >
                {pointerDrag?.type === 'event' && (
                  <View
                    style={{
                      backgroundColor: hoveredCartZone ? '#FEF3C7' : '#FFFBEB',
                      borderColor: hoveredCartZone ? '#D97706' : '#F59E0B',
                      borderWidth: 2,
                      borderStyle: 'dashed',
                      borderRadius: 10,
                      padding: 10,
                      alignItems: 'center',
                      gap: 3,
                    }}
                  >
                    <ShoppingBag size={18} color="#D97706" />
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#B45309' }}>
                      📥 Thả vào đây để đưa về Giỏ chờ
                    </Text>
                    <Text style={{ fontSize: 10, color: '#92400E' }}>
                      (Để đổi sang ngày khác hoặc xếp lại)
                    </Text>
                  </View>
                )}

                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <ShoppingBag size={15} color="#B06000" />
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#1B2420' }}>
                      Khay Giỏ Hàng Chờ Xếp Lịch
                    </Text>
                    <View
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 10,
                        backgroundColor: '#FEF7E0',
                        borderWidth: 1,
                        borderColor: '#B06000',
                      }}
                    >
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#B06000' }}>
                        {standbyList.length} địa điểm
                      </Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    {!readOnly && !isDetailPage && !onBackToCollecting && (
                      <Pressable
                        testID="btn-open-cart-add-options-bottom"
                        onPress={handleLoadMoreStandbyPlaces}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                          paddingVertical: 5,
                          paddingHorizontal: 11,
                          borderRadius: 10,
                          backgroundColor: '#E8F0FE',
                          borderWidth: 1,
                          borderColor: '#1A73E8',
                          cursor: 'pointer' as any,
                        }}
                      >
                        <MapPin size={12} color="#1A73E8" />
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#1A73E8' }}>
                          🗺️ Thêm từ Live Map
                        </Text>
                      </Pressable>
                    )}

                    {/* Nút AI Tối ưu lịch trình tự động từ giỏ hàng */}
                    {standbyList.length > 0 && (
                      <Pressable
                        testID="btn-ai-optimize-schedule"
                        onPress={handleAiOptimizeSchedule}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                          paddingVertical: 5,
                          paddingHorizontal: 11,
                          borderRadius: 10,
                          backgroundColor: '#F3E8FD',
                          borderWidth: 1,
                          borderColor: '#8430CE',
                          cursor: 'pointer' as any,
                        }}
                      >
                        <Sparkles size={12} color="#8430CE" />
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#8430CE' }}>
                          Xếp nhanh theo khoảng cách
                        </Text>
                      </Pressable>
                    )}

                    {isDetailPage && (
                      <Pressable
                        onPress={() => setShowCartInDetail(false)}
                        style={{
                          paddingVertical: 4,
                          paddingHorizontal: 8,
                          borderRadius: 8,
                          backgroundColor: '#F1F3F4',
                          cursor: 'pointer' as any,
                        }}
                      >
                        <Text style={{ fontSize: 10, fontWeight: '700', color: '#5F6368' }}>Thu gọn</Text>
                      </Pressable>
                    )}
                  </View>
                </View>

                {standbyList.length === 0 ? (
                  <View
                    style={{
                      paddingVertical: 18,
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderWidth: 1,
                      borderStyle: 'dashed',
                      borderColor: 'rgba(27,36,32,0.1)',
                      borderRadius: 12,
                      backgroundColor: '#FAFAFA',
                      gap: 10,
                      position: 'relative' as any,
                    }}
                  >
                    <Text style={{ fontSize: 11, color: '#5F6368', fontWeight: '500' }}>
                      🎉 Đã xếp toàn bộ địa điểm vào Lịch trình! Kéo sự kiện từ lịch thả vào đây nếu muốn đưa lại giỏ chờ.
                    </Text>
                    {!readOnly && !isDetailPage && !onBackToCollecting && (
                      <Pressable
                        testID="btn-load-more-standby"
                        onPress={handleLoadMoreStandbyPlaces}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                          paddingVertical: 7,
                          paddingHorizontal: 14,
                          borderRadius: 10,
                          backgroundColor: '#0f4c5c',
                          cursor: 'pointer' as any,
                        }}
                      >
                        <MapPin size={13} color="#FFFFFF" />
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>
                          🗺️ Mở Live Map nhặt thêm điểm
                        </Text>
                      </Pressable>
                    )}
                  </View>
                ) : (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
                  >
                    {standbyList.map((item) => {
                      const colors = CATEGORY_COLORS[item.category] || CATEGORY_COLORS.default;
                      const isSelected = selectedPlaceToPlace?.id === item.id;

                      return (
                        <View
                          key={item.id}
                          testID={`standby-chip-${item.id}`}
                          // @ts-ignore
                          onPointerDown={(e: any) => {
                            if (e?.target?.closest?.('button, [role="button"], a')) return;
                            handleStartPointerDrag(item, 'standby', e);
                          }}
                          style={{
                            width: 205,
                            backgroundColor: isSelected ? '#E8F0FE' : '#FFFFFF',
                            borderRadius: 12,
                            borderWidth: 1.5,
                            borderColor: isSelected ? '#1A73E8' : 'rgba(27,36,32,0.12)',
                            padding: 10,
                            gap: 6,
                            boxShadow: '0 2px 6px rgba(0,0,0,0.04)' as any,
                          }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                            <View
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                backgroundColor: colors.lightBg,
                                paddingHorizontal: 6,
                                paddingVertical: 2,
                                borderRadius: 6,
                              }}
                            >
                              <Text style={{ fontSize: 10 }}>{colors.emoji}</Text>
                              <Text style={{ fontSize: 9, fontWeight: '800', color: colors.text }}>
                                {CATEGORY_NAMES_VI[item.category] || item.category}
                              </Text>
                            </View>

                            {Boolean(item.partner_id || item.is_pro_partner || item.is_partner || (item.i18n as any)?.is_pro_partner || (item.i18n as any)?.partner_id) && (
                              <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1, borderColor: '#F59E0B' }}>
                                <Text style={{ fontSize: 8, fontWeight: '800', color: '#B45309' }}>Dữ liệu Pro</Text>
                              </View>
                            )}

                            <Text style={{ fontSize: 10, fontWeight: '800', color: '#137333' }}>
                              {formatPlacePrice({ estimated_cost: item.cost, original_price: item.original_price, i18n: item.i18n })}
                            </Text>
                          </View>

                          {(() => {
                            const currentLocked = lockedItemsRef.current || lockedItems;
                            const lockUserId = currentLocked
                              ? (
                                  currentLocked[item.id] ||
                                  (item.id ? currentLocked[String(item.id)] : null) ||
                                  ((item as any).item_id ? currentLocked[(item as any).item_id] : null) ||
                                  ((item as any).item_id ? currentLocked[String((item as any).item_id)] : null) ||
                                  currentLocked[item.name] ||
                                  ((item as any).title ? currentLocked[(item as any).title] : null)
                                )
                              : null;
                            const members = onlineMembersRef.current || onlineMembers;
                            const lockUserName = lockUserId
                              ? (members?.find((m: any) => m.user_id === lockUserId)?.display_name || 'Thành viên')
                              : null;
                            return lockUserName ? (
                              <View
                                testID={`lock-badge-${item.id}`}
                                {...({ 'data-testid': `lock-badge-${item.id}` } as any)}
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 3,
                                  paddingHorizontal: 6,
                                  paddingVertical: 2,
                                  borderRadius: 6,
                                  backgroundColor: '#FEF3C7',
                                  borderWidth: 1,
                                  borderColor: '#F59E0B',
                                  alignSelf: 'flex-start',
                                }}
                              >
                                <Lock size={10} color="#D97706" />
                                <Text
                                  testID={`lock-badge-text-${item.id}`}
                                  {...({ 'data-testid': `lock-badge-text-${item.id}` } as any)}
                                  style={{ fontSize: 9, fontWeight: '800', color: '#B45309' }}
                                >
                                  {lockUserName} đang giữ
                                </Text>
                              </View>
                            ) : null;
                          })()}

                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#202124' }} numberOfLines={1}>
                            {item.name}
                          </Text>

                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 4 }}>
                            {/* Grip Handle for Pointer Drag (Desktop only) */}
                            {isDesktop ? (
                              <View
                                // @ts-ignore
                                onPointerDown={(e: any) => handleStartPointerDrag(item, 'standby', e)}
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 2,
                                  paddingVertical: 4,
                                  paddingHorizontal: 6,
                                  borderRadius: 6,
                                  backgroundColor: '#F1F3F4',
                                  cursor: 'grab' as any,
                                  touchAction: 'none' as any,
                                }}
                              >
                                <GripVertical size={12} color="#5F6368" />
                                <Text style={{ fontSize: 9, color: '#5F6368', fontWeight: '700' }}>Kéo</Text>
                              </View>
                            ) : null}

                            {!readOnly && (
                              <Pressable
                                testID={`btn-quick-add-${item.id}`}
                                onPress={() => handleQuickAddPress(item)}
                                style={{
                                  flex: 1,
                                  paddingHorizontal: 8,
                                  paddingVertical: 6,
                                  borderRadius: 6,
                                  backgroundColor: '#1A73E8',
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: 3,
                                  cursor: 'pointer' as any,
                                }}
                              >
                                <Plus size={11} color="#FFFFFF" />
                                <Text style={{ fontSize: 10, fontWeight: '800', color: '#FFFFFF' }} numberOfLines={1}>
                                  {selectedTargetHour !== null
                                    ? `+ ${selectedTargetHour < 10 ? '0' + selectedTargetHour : selectedTargetHour}:00`
                                    : `+ Ngày ${activeDay}`}
                                </Text>
                              </Pressable>
                            )}

                            <Pressable
                              testID={`btn-quick-place-${item.id}`}
                              onPress={() => {
                                if (isSelected) {
                                  setSelectedPlaceToPlace(null);
                                } else {
                                  setSelectedPlaceToPlace(item);
                                }
                              }}
                              style={{
                                paddingHorizontal: 7,
                                paddingVertical: 6,
                                borderRadius: 6,
                                backgroundColor: isSelected ? '#1A73E8' : 'rgba(26,115,232,0.08)',
                                cursor: 'pointer' as any,
                              }}
                            >
                              <Text style={{ fontSize: 10, fontWeight: '800', color: isSelected ? '#FFFFFF' : '#1A73E8' }}>
                                {isSelected ? '✓ Đang chọn' : '+ Đặt giờ'}
                              </Text>
                            </Pressable>
                          </View>
                        </View>
                      );
                    })}
                  </ScrollView>
                )}
              </View>
            )}

            {/* ── MODAL GHI / SỬA CHI TIÊU THEO TỪNG NGÀY & ĐỊA ĐIỂM (TỰ ĐỘNG PHÂN LOẠI) ── */}
            <Modal
              visible={expenseModalOpen}
              transparent={true}
              animationType="fade"
              onRequestClose={() => {
                if (deletingExpenseId) return;
                setExpenseModalOpen(false);
                setEditingLogId(null);
              }}
            >
              <View
                style={{
                  flex: 1,
                  backgroundColor: 'rgba(0, 0, 0, 0.55)',
                  justifyContent: 'center',
                  alignItems: 'center',
                  paddingHorizontal: 12,
                  paddingVertical: 16,
                }}
              >
                <KeyboardAvoidingView
                  behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                  style={{
                    width: '100%',
                    maxWidth: 440,
                    height: (expenseForActivity ? Math.min(windowHeight * 0.76, 390) : Platform.OS === 'web' ? '78vh' : Math.min(windowHeight * 0.78, 580)) as any,
                    maxHeight: (Platform.OS === 'web' ? '80vh' : Math.min(windowHeight * 0.80, 600)) as any,
                    backgroundColor: '#FFFFFF',
                    borderRadius: 20,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    boxShadow: '0 20px 40px rgba(0,0,0,0.25)' as any,
                  }}
                >
                  {/* Header của Modal: Cố định ở trên cùng */}
                  <View
                    style={{
                      flexShrink: 0,
                      paddingHorizontal: 16,
                      paddingTop: 16,
                      paddingBottom: 10,
                      borderBottomWidth: 1,
                      borderBottomColor: '#F1F5F9',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      backgroundColor: '#FFFFFF',
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <DollarSign size={18} color="#137333" />
                      <Text style={{ fontSize: 16, fontWeight: '800', color: '#1B2420' }}>
                        {editingLogId ? '✏️ Chỉnh sửa chi tiêu (Sửa bất cứ lúc nào)' : '💰 Ghi nhận chi tiêu theo ngày'}
                      </Text>
                    </View>
                    <Pressable
                      testID="btn-close-expense-modal"
                      disabled={Boolean(deletingExpenseId)}
                      onPress={() => {
                        setExpenseModalOpen(false);
                        setEditingLogId(null);
                      }}
                      style={{ padding: 4, cursor: 'pointer' as any }}
                    >
                      <X size={18} color="#5F6368" />
                    </Pressable>
                  </View>

                  {/* ScrollView bọc toàn bộ nội dung Bước 1, Bước 2, Bước 3, Bước 4, Bước 5 */}
                  <ScrollView
                    ref={expenseScrollViewRef}
                    style={{ flex: 1, minHeight: 0 }}
                    contentContainerStyle={{ padding: 16, paddingBottom: 24, gap: 14 }}
                    showsVerticalScrollIndicator={true}
                    keyboardShouldPersistTaps="handled"
                    nestedScrollEnabled={true}
                    scrollEventThrottle={16}
                  >
                    {expenseForActivity ? (
                      <Text style={{ color: '#5F6368', fontSize: 12 }}>
                        {customPlaceName} · {selectedExpenseDay === 0 ? 'Ngày đã xóa' : `Ngày ${selectedExpenseDay}`}
                      </Text>
                    ) : <>
                    {/* BƯỚC 1: CLICK VÔ NGÀY NÀO */}
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#1B2420' }}>
                        {selectedExpenseDay === 0 ? 'Khoản chi thuộc ngày đã xóa. Bạn có thể chọn ngày khác.' : '📅 Bước 1: Chọn ngày diễn ra chi tiêu:'}
                      </Text>
                      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                        {Array.from({ length: daysCount }, (_, i) => i + 1).map((d) => {
                          const isDaySelected = selectedExpenseDay === d;
                          const dayExpenseCount = expenseLogs.filter((l) => l.dayNumber === d).length;
                          return (
                            <Pressable
                              key={d}
                              testID={`btn-select-expense-day-${d}`}
                              onPress={() => handleChangeExpenseDayInModal(d)}
                              style={{
                                paddingHorizontal: 12,
                                paddingVertical: 6,
                                borderRadius: 10,
                                backgroundColor: isDaySelected ? '#1A73E8' : '#F1F3F4',
                                borderWidth: 1,
                                borderColor: isDaySelected ? '#1A73E8' : 'rgba(27,36,32,0.08)',
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                cursor: 'pointer' as any,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 12,
                                  fontWeight: '800',
                                  color: isDaySelected ? '#FFFFFF' : '#3C4043',
                                }}
                              >
                                Ngày {d}
                              </Text>
                              {dayExpenseCount > 0 && (
                                <View
                                  style={{
                                    paddingHorizontal: 5,
                                    paddingVertical: 1,
                                    borderRadius: 6,
                                    backgroundColor: isDaySelected ? 'rgba(255,255,255,0.25)' : '#E6F4EA',
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 9,
                                      fontWeight: '800',
                                      color: isDaySelected ? '#FFFFFF' : '#137333',
                                    }}
                                  >
                                    {dayExpenseCount}
                                  </Text>
                                </View>
                              )}
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>

                    {/* BƯỚC 2: CHỌN ĐỊA ĐIỂM CỦA NGÀY ĐÓ (GRID 2 CỘT GỌN GÀNG) */}
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#1B2420' }}>
                        {selectedExpenseDay === 0 ? '📍 Bước 2: Chọn địa điểm:' : `📍 Bước 2: Chọn địa điểm trong Ngày ${selectedExpenseDay}:`}
                      </Text>
                      {(() => {
                        const dayEvs = events.filter((e) => Number(e.dayNumber) === Number(selectedExpenseDay));
                        return (
                          <View style={{ gap: 6 }}>
                            {dayEvs.length > 0 ? (
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {dayEvs.map((ev) => {
                                  const isSelected = selectedPlaceId === ev.id;
                                  const autoCat = autoClassifyCategory(ev.category, ev.title);
                                  return (
                                    <Pressable
                                      key={ev.id}
                                      testID={`btn-select-place-${ev.id}`}
                                      onPress={() => handleSelectPlaceInModal(ev.id)}
                                      style={{
                                        width: '48.5%',
                                        paddingHorizontal: 8,
                                        paddingVertical: 6,
                                        borderRadius: 8,
                                        backgroundColor: isSelected ? '#E8F0FE' : '#FAFAFA',
                                        borderWidth: 1.5,
                                        borderColor: isSelected ? '#1A73E8' : 'rgba(27,36,32,0.1)',
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 4,
                                        cursor: 'pointer' as any,
                                      }}
                                    >
                                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1, minWidth: 0 }}>
                                        <Text style={{ fontSize: 12 }}>{autoCat.emoji}</Text>
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                          <Text
                                            numberOfLines={1}
                                            style={{
                                              fontSize: 11,
                                              fontWeight: '800',
                                              color: isSelected ? '#1A73E8' : '#202124',
                                            }}
                                          >
                                            {ev.title}
                                          </Text>
                                          <Text numberOfLines={1} style={{ fontSize: 9.5, color: '#5F6368' }}>
                                            {formatCalendarTime(eventStart(ev))} · {formatPlaceCost(ev.cost)}
                                          </Text>
                                        </View>
                                      </View>
                                      {isSelected && <Check size={13} color="#1A73E8" />}
                                    </Pressable>
                                  );
                                })}
                              </View>
                            ) : (
                              <Text style={{ fontSize: 11, color: '#80868B', fontStyle: 'italic' }}>
                                Ngày này chưa có địa điểm trên lịch trình. Bạn có thể ghi nhận chi phí phát sinh bên dưới:
                              </Text>
                            )}

                            {/* Tùy chọn chi phí phát sinh ngoài lịch */}
                            <Pressable
                              testID="btn-select-place-custom"
                              onPress={() => handleSelectPlaceInModal('custom')}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 6,
                                borderRadius: 8,
                                backgroundColor: selectedPlaceId === 'custom' ? '#FFF8E1' : '#FAFAFA',
                                borderWidth: 1.5,
                                borderColor: selectedPlaceId === 'custom' ? '#FBBC04' : 'rgba(27,36,32,0.1)',
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 6,
                                cursor: 'pointer' as any,
                              }}
                            >
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Plus size={13} color="#B06000" />
                                <Text style={{ fontSize: 11, fontWeight: '800', color: '#B06000' }}>
                                  + Địa điểm / Chi phí phát sinh khác ngoài lịch
                                </Text>
                              </View>
                              {selectedPlaceId === 'custom' && <Check size={13} color="#B06000" />}
                            </Pressable>

                            {selectedPlaceId === 'custom' && (
                              <TextInput
                                testID="input-custom-place-name"
                                value={customPlaceName}
                                onFocus={() => setTimeout(() => expenseScrollViewRef.current?.scrollToEnd({ animated: true }), 150)}
                                onChangeText={(text) => {
                                  setCustomPlaceName(text);
                                  const autoCat = autoClassifyCategory(undefined, text);
                                  setManualCategory(autoCat.key);
                                }}
                                placeholder="Nhập tên địa điểm hoặc dịch vụ (ví dụ: Chè 4 Mùa, Grab sân bay...)"
                                style={{
                                  borderWidth: 1,
                                  borderColor: '#FBBC04',
                                  borderRadius: 8,
                                  paddingHorizontal: 10,
                                  paddingVertical: 7,
                                  fontSize: 12,
                                  backgroundColor: '#FFFFFF',
                                }}
                              />
                            )}
                          </View>
                        );
                      })()}
                    </View>

                    {/* BƯỚC 3: TỰ ĐỘNG PHÂN LOẠI 5 HẠNG MỤC */}
                    {(() => {
                      let activeCatKey: 'dining' | 'cafe' | 'hotel' | 'attraction' | 'other' = 'dining';
                      if (selectedPlaceId && selectedPlaceId !== 'custom') {
                        const ev = events.find((e) => e.id === selectedPlaceId);
                        if (ev) {
                          activeCatKey = manualCategory || autoClassifyCategory(ev.category, ev.title).key;
                        }
                      } else {
                        activeCatKey = manualCategory || autoClassifyCategory(undefined, customPlaceName).key;
                      }

                      const catMap = {
                        dining: { label: 'Ăn uống', emoji: '🍽️', color: '#137333', bg: '#E6F4EA' },
                        cafe: { label: 'Cà phê', emoji: '☕', color: '#B06000', bg: '#FEF7E0' },
                        hotel: { label: 'Nghỉ ngơi', emoji: '🛏️', color: '#8430CE', bg: '#F3E8FD' },
                        attraction: { label: 'Vui chơi', emoji: '🎡', color: '#1A73E8', bg: '#E8F0FE' },
                        other: { label: 'Khác', emoji: '📦', color: '#5F6368', bg: '#F1F3F4' },
                      };

                      const currentCatInfo = catMap[activeCatKey] || catMap.other;

                      return (
                        <View style={{ gap: 6 }}>
                          <View
                            style={{
                              backgroundColor: currentCatInfo.bg,
                              borderRadius: 10,
                              padding: 8,
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                            }}
                          >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Sparkles size={14} color={currentCatInfo.color} />
                              <Text style={{ fontSize: 12, fontWeight: '800', color: currentCatInfo.color }}>
                                ⚡ Tự động phân loại: {currentCatInfo.label} {currentCatInfo.emoji}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 10, color: currentCatInfo.color, fontStyle: 'italic' }}>
                              (Dựa theo tên & địa điểm)
                            </Text>
                          </View>

                          {/* 5 chip đổi hạng mục nhanh nếu muốn */}
                          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                            {(['dining', 'cafe', 'hotel', 'attraction', 'other'] as const).map((catKey) => {
                              const info = catMap[catKey];
                              const isCatActive = activeCatKey === catKey;
                              return (
                                <Pressable
                                  key={catKey}
                                  testID={`btn-category-${catKey}`}
                                  onPress={() => setManualCategory(catKey)}
                                  style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    backgroundColor: isCatActive ? info.bg : '#F8F9FA',
                                    borderWidth: 1,
                                    borderColor: isCatActive ? info.color : 'rgba(27,36,32,0.08)',
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    cursor: 'pointer' as any,
                                  }}
                                >
                                  <Text style={{ fontSize: 11 }}>{info.emoji}</Text>
                                  <Text
                                    style={{
                                      fontSize: 11,
                                      fontWeight: isCatActive ? '800' : '600',
                                      color: isCatActive ? info.color : '#5F6368',
                                    }}
                                  >
                                    {info.label}
                                  </Text>
                                  {isCatActive && <Check size={11} color={info.color} />}
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      );
                    })()}

                    </>}
                    {/* BƯỚC 4: NHẬP TIỀN VÔ */}
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#1B2420' }}>
                        {expenseForActivity ? 'Số tiền thực tế (VND)' : '💵 Bước 4: Nhập số tiền thực tế (VND):'}
                      </Text>
                      <TextInput
                        testID="input-expense-amount"
                        value={expenseAmountInput}
                        onFocus={() => setTimeout(() => expenseScrollViewRef.current?.scrollToEnd({ animated: true }), 150)}
                        onChangeText={setExpenseAmountInput}
                        placeholder="Nhập số tiền thực tế (ví dụ: 50k, 120000, 1.5tr)"
                        keyboardType="numeric"
                        style={{
                          borderWidth: 1.5,
                          borderColor: '#137333',
                          borderRadius: 10,
                          paddingHorizontal: 12,
                          paddingVertical: 9,
                          fontSize: 16,
                          fontWeight: '800',
                          color: '#137333',
                          backgroundColor: '#FFFFFF',
                        }}
                      />
                      {(() => {
                        const parsed = parseCurrencyInput(expenseAmountInput);
                        if (parsed > 0) {
                          return (
                            <Text
                              testID="text-expense-amount-preview"
                              style={{ fontSize: 12, fontWeight: '700', color: '#137333' }}
                            >
                              ≈ ({parsed.toLocaleString('vi-VN')} đ)
                            </Text>
                          );
                        }
                        return null;
                      })()}
                      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                        {[20000, 50000, 100000, 200000, 500000].map((amt) => (
                          <Pressable
                            key={amt}
                            testID={`btn-quick-expense-${amt}`}
                            onPress={() => {
                              const cur = parseCurrencyInput(expenseAmountInput);
                              const next = cur > 0 ? cur + amt : amt;
                              setExpenseAmountInput(String(next));
                            }}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 5,
                              borderRadius: 6,
                              backgroundColor: '#E8F5E9',
                              borderWidth: 1,
                              borderColor: '#C8E6C9',
                              cursor: 'pointer' as any,
                            }}
                          >
                            <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#137333' }}>
                              +{amt >= 1000000 ? `${amt / 1000000}tr` : `${amt / 1000}k`}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>

                    {/* BƯỚC 5: GHI CHÚ */}
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#202124' }}>
                        📝 Ghi chú chi tiết (tùy chọn, để nhớ khi sửa sai):
                      </Text>
                      <TextInput
                        testID="input-expense-note"
                        value={expenseNoteInput}
                        onChangeText={setExpenseNoteInput}
                        placeholder="Ví dụ: 2 bát phở bò tái nạm + quẩy giòn..."
                        style={{
                          borderWidth: 1,
                          borderColor: '#DADCE0',
                          borderRadius: 10,
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          fontSize: 13,
                          color: '#1B2420',
                          backgroundColor: '#FFFFFF',
                        }}
                      />
                    </View>
                  </ScrollView>

                  {deleteExpenseError ? (
                    <Text accessibilityRole="alert" style={{ paddingHorizontal: 16, color: '#B3261E' }}>{deleteExpenseError}</Text>
                  ) : null}
                  {/* Footer Modal: Luôn cố định vững chắc ở chân modal */}
                  <View
                    style={{
                      flexShrink: 0,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      borderTopWidth: 1,
                      borderTopColor: '#F1F5F9',
                      backgroundColor: '#FAFAFA',
                    }}
                  >
                    {editingLogId && canEditBudget !== false && (
                      <Pressable accessibilityRole="button" testID="btn-delete-expense-modal"
                        disabled={Boolean(deletingExpenseId)} onPress={() => handleDeleteLog(editingLogId)}
                        style={{ paddingVertical: 11, paddingHorizontal: 8 }}>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#B3261E' }}>
                          {deletingExpenseId ? 'Đang xóa…' : 'Xóa chi tiêu'}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      disabled={Boolean(deletingExpenseId)}
                      onPress={() => {
                        setExpenseModalOpen(false);
                        setEditingLogId(null);
                      }}
                      style={{
                        flex: 1,
                        paddingVertical: 11,
                        alignItems: 'center',
                        borderRadius: 10,
                        backgroundColor: '#F1F3F4',
                        cursor: 'pointer' as any,
                      }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#5F6368' }}>Hủy</Text>
                    </Pressable>
                    <Pressable
                      testID="btn-confirm-save-expense"
                      disabled={Boolean(deletingExpenseId)}
                      onPress={handleSaveExpense}
                      style={{
                        flex: 2,
                        paddingVertical: 11,
                        alignItems: 'center',
                        borderRadius: 10,
                        backgroundColor: '#137333',
                        cursor: 'pointer' as any,
                        boxShadow: '0 2px 6px rgba(19, 115, 51, 0.3)' as any,
                      }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF' }}>
                        {editingLogId ? '✓ Cập nhật chi tiêu' : '✓ Lưu chi tiêu'}
                      </Text>
                    </Pressable>
                  </View>
                </KeyboardAvoidingView>
              </View>
            </Modal>

            {/* ── MODAL NHẬT KÝ CHI TIÊU & LỊCH SỬ CHỈNH SỬA / SỬA SAI ── */}
            <Modal
              visible={showExpenseLogModal}
              transparent={true}
              animationType="fade"
              onRequestClose={() => setShowExpenseLogModal(false)}
            >
              <View
                style={{
                  flex: 1,
                  backgroundColor: 'rgba(0, 0, 0, 0.55)',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 16,
                }}
              >
                <View
                  style={{
                    width: '100%',
                    maxWidth: 560,
                    maxHeight: (Platform.OS === 'web' ? '88vh' : Math.min(windowHeight * 0.88, 680)) as any,
                    backgroundColor: '#FFFFFF',
                    borderRadius: 20,
                    padding: 20,
                    gap: 14,
                    boxShadow: '0 20px 40px rgba(0,0,0,0.2)' as any,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Clock size={18} color="#1A73E8" />
                      <Text style={{ fontSize: 16, fontWeight: '800', color: '#1B2420' }}>
                        Nhật ký Ghi
                      </Text>
                    </View>
                    <Pressable
                      testID="btn-close-log-modal"
                      onPress={() => setShowExpenseLogModal(false)}
                      style={{ padding: 4, cursor: 'pointer' as any }}
                    >
                      <X size={18} color="#5F6368" />
                    </Pressable>
                  </View>

                  {/* Thanh lọc theo ngày */}
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Pressable
                      testID="filter-log-all"
                      onPress={() => setFilterLogDay('all')}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 8,
                        backgroundColor: filterLogDay === 'all' ? '#1A73E8' : '#F1F3F4',
                        cursor: 'pointer' as any,
                      }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '700', color: filterLogDay === 'all' ? '#FFFFFF' : '#5F6368' }}>
                        Tất cả ({expenseLogs.length})
                      </Text>
                    </Pressable>
                    {Array.from({ length: daysCount }, (_, i) => i + 1).map((d) => {
                      const count = expenseLogs.filter((l) => l.dayNumber === d).length;
                      const isFilterActive = filterLogDay === d;
                      return (
                        <Pressable
                          key={d}
                          testID={`filter-log-day-${d}`}
                          onPress={() => setFilterLogDay(d)}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 8,
                            backgroundColor: isFilterActive ? '#1A73E8' : '#F1F3F4',
                            cursor: 'pointer' as any,
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '700', color: isFilterActive ? '#FFFFFF' : '#5F6368' }}>
                            Ngày {d} ({count})
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  {/* Summary bar */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#E8F0FE', padding: 10, borderRadius: 12 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#1A73E8' }}>
                      Tổng thực tế: {(totalActual / 1000).toLocaleString('vi-VN')}k ({expenseLogs.length} khoản chi)
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      {canEditBudget !== false && (
                        <Pressable
                          onPress={() => {
                            setShowExpenseLogModal(false);
                            openAddExpenseModal(filterLogDay === 'all' ? activeDay : filterLogDay);
                          }}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            backgroundColor: '#137333',
                            cursor: 'pointer' as any,
                          }}
                        >
                          <Text style={{ fontSize: 10, fontWeight: '800', color: '#FFFFFF' }}>+ Ghi thêm</Text>
                        </Pressable>
                      )}
                      {canEditBudget !== false && expenseLogs.length > 0 && (
                        <Pressable
                          onPress={handleClearAllLogs}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            backgroundColor: '#FCE8E6',
                            cursor: 'pointer' as any,
                          }}
                        >
                          <Text style={{ fontSize: 10, fontWeight: '800', color: '#C5221F' }}>Xóa tất cả</Text>
                        </Pressable>
                      )}
                    </View>
                  </View>

                  {/* List of items */}
                  <ScrollView style={{ maxHeight: 380 }} showsVerticalScrollIndicator={true}>
                    {(() => {
                      const displayedLogs = filterLogDay === 'all'
                        ? expenseLogs
                        : expenseLogs.filter((l) => l.dayNumber === filterLogDay);

                      if (displayedLogs.length === 0) {
                        return (
                          <View style={{ paddingVertical: 30, alignItems: 'center', gap: 8 }}>
                            <ShoppingBag size={28} color="#DADCE0" />
                            <Text style={{ fontSize: 13, color: '#80868B', fontWeight: '500' }}>
                              Chưa có khoản chi tiêu nào{filterLogDay !== 'all' ? ` cho Ngày ${filterLogDay}` : ''}.
                            </Text>
                            {canEditBudget !== false && (
                              <Pressable
                                onPress={() => {
                                  setShowExpenseLogModal(false);
                                  openAddExpenseModal(filterLogDay === 'all' ? activeDay : filterLogDay);
                                }}
                                style={{
                                  marginTop: 6,
                                  paddingHorizontal: 12,
                                  paddingVertical: 6,
                                  borderRadius: 8,
                                  backgroundColor: '#137333',
                                  cursor: 'pointer' as any,
                                }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>
                                  + Ghi nhận chi tiêu ngay
                                </Text>
                              </Pressable>
                            )}
                          </View>
                        );
                      }

                      return (
                        <View style={{ gap: 8 }}>
                          {displayedLogs.map((log) => (
                            <View
                              key={log.id}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                padding: 10,
                                borderRadius: 12,
                                backgroundColor: '#F8F9FA',
                                borderWidth: 1,
                                borderColor: 'rgba(27,36,32,0.06)',
                                gap: 10,
                              }}
                            >
                              <View style={{ flex: 1, gap: 3 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <View
                                    style={{
                                      paddingHorizontal: 6,
                                      paddingVertical: 2,
                                      borderRadius: 4,
                                      backgroundColor: '#E8F0FE',
                                    }}
                                  >
                                    <Text style={{ fontSize: 9, fontWeight: '800', color: '#1A73E8' }}>
                                      {log.dayNumber === 0 ? 'Ngày đã xóa' : `Ngày ${log.dayNumber}`}
                                    </Text>
                                  </View>
                                  <View
                                    style={{
                                      paddingHorizontal: 6,
                                      paddingVertical: 2,
                                      borderRadius: 4,
                                      backgroundColor: '#E6F4EA',
                                    }}
                                  >
                                    <Text style={{ fontSize: 9, fontWeight: '800', color: '#137333' }}>
                                      {log.categoryLabel}
                                    </Text>
                                  </View>
                                  {(log.isEdited || (log.editHistory && log.editHistory.length > 0)) && (
                                    <View
                                      style={{
                                        paddingHorizontal: 6,
                                        paddingVertical: 2,
                                        borderRadius: 4,
                                        backgroundColor: '#FEF3C7',
                                        borderWidth: 1,
                                        borderColor: '#FDE68A',
                                      }}
                                    >
                                      <Text style={{ fontSize: 9, fontWeight: '700', color: '#B45309' }}>
                                        Đã sửa
                                      </Text>
                                    </View>
                                  )}
                                  <Text style={{ fontSize: 10, color: '#80868B' }}>
                                    {log.timestamp}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 13, fontWeight: '800', color: '#202124' }}>
                                  {log.placeName}
                                </Text>
                                {log.note ? (
                                  <Text style={{ fontSize: 11, color: '#5F6368' }}>
                                    {log.note}
                                  </Text>
                                ) : null}
                                {(log.editHistory && log.editHistory.length > 0) ? (
                                  <View style={{ marginTop: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: 'rgba(0,0,0,0.06)' }}>
                                    <Text style={{ fontSize: 9, color: '#80868B', fontWeight: '700', marginBottom: 2 }}>
                                      Lịch sử sửa ({log.editHistory.length}):
                                    </Text>
                                    {log.editHistory.map((h, idx) => (
                                      <Text key={idx} style={{ fontSize: 9, color: '#9AA0A6' }}>
                                        • {new Date(h.editedAt).toLocaleString('vi-VN')}{h.previousAmount != null ? `: ${(h.previousAmount/1000).toLocaleString('vi-VN')}k` : ''}{h.previousPlaceName ? ` — ${h.previousPlaceName}` : ''}
                                      </Text>
                                    ))}
                                  </View>
                                ) : null}
                              </View>

                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#137333' }}>
                                    +{(log.amount / 1000).toLocaleString('vi-VN')}k
                                  </Text>

                                  {/* Nút SỬA (thích sửa lúc nào cũng được) */}
                                  {canEditBudget !== false && (
                                    <Pressable
                                      testID={`btn-edit-log-${log.id}`}
                                      onPress={() => openEditExpenseLog(log)}
                                      style={{
                                        padding: 6,
                                        borderRadius: 6,
                                        backgroundColor: '#E8F0FE',
                                        cursor: 'pointer' as any,
                                      }}
                                      accessibilityLabel="Sửa bản ghi này"
                                    >
                                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#1A73E8' }}>✏️ Sửa</Text>
                                    </Pressable>
                                  )}

                                  {/* Nút XÓA (để sửa sai) */}
                                  {canEditBudget !== false && (
                                    <Pressable
                                      testID={`btn-delete-log-${log.id}`}
                                      disabled={Boolean(deletingExpenseId)}
                                      onPress={() => handleDeleteLog(log.id)}
                                      style={{
                                        padding: 6,
                                        borderRadius: 6,
                                        backgroundColor: '#FCE8E6',
                                        cursor: 'pointer' as any,
                                      }}
                                      accessibilityLabel="Xóa bản ghi này"
                                    >
                                      <Trash2 size={13} color="#C5221F" />
                                    </Pressable>
                                  )}
                                </View>
                            </View>
                          ))}
                        </View>
                      );
                    })()}
                  </ScrollView>

                  {deleteExpenseError ? (
                    <Text accessibilityRole="alert" style={{ color: '#B3261E' }}>{deleteExpenseError}</Text>
                  ) : null}
                  <Pressable
                    onPress={() => setShowExpenseLogModal(false)}
                    style={{
                      paddingVertical: 10,
                      alignItems: 'center',
                      borderRadius: 10,
                      backgroundColor: '#F1F3F4',
                      cursor: 'pointer' as any,
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '700', color: '#3C4043' }}>Đóng</Text>
                  </Pressable>
                </View>
              </View>
            </Modal>
          </View>
        </View>
      </View>

      {dayToDelete && (
        <Modal transparent animationType="fade" onRequestClose={() => !deletingDay && setDayToDelete(null)}>
          <View style={{ flex: 1 }} accessibilityViewIsModal>
            <ConfirmModal
              visible
              title={`Xóa Ngày ${dayToDelete.day}?`}
              message={'Chọn cách xử lý các hoạt động trong ngày. Các khoản đã chi vẫn nằm trong nhật ký.'
                + (isUserPro ? '' : ' Cần Pro để mở Giỏ chờ.')}
              confirmText={deletingDay ? 'Đang xóa…' : 'Bỏ hết hoạt động'}
              isDestructive
              busy={deletingDay || calendarSaving}
              secondaryAction={{ text: 'Đưa tất cả về giỏ', onPress: () => handleRemoveDay(true) }}
              onConfirm={() => handleRemoveDay(false)}
              onCancel={() => setDayToDelete(null)}
            />
          </View>
        </Modal>
      )}

      {plannedBudgetDraft && (
        <Modal transparent animationType="fade" onRequestClose={() => !savingPlannedBudget && setPlannedBudgetDraft(null)}>
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 16 }}>
            <View style={{ width: '100%', maxWidth: 420, maxHeight: '95%', backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, gap: 12 }}>
              <Text style={{ fontSize: 17, fontWeight: '800', color: '#0F4C5C' }}>Ngân sách dự định · Ngày {activeDay}</Text>
              <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 10 }}>
                {PLANNED_BUDGET_FIELDS.map(([key, label]) => (
                  <View key={key} style={{ gap: 4 }}>
                    <Text style={{ fontWeight: '700', color: '#202124' }}>{label} (VND)</Text>
                    <TextInput accessibilityLabel={label + ' (VND)'} keyboardType="number-pad"
                      placeholder={key === 'total' ? 'Để trống để tự cộng các hạng mục' : 'Chưa nhập'}
                      placeholderTextColor="#5F6368" editable={!savingPlannedBudget}
                      value={plannedBudgetDraft[key] ?? ''}
                      onChangeText={value => setPlannedBudgetDraft(draft => draft && { ...draft, [key]: value })}
                      style={{ minHeight: 42, paddingHorizontal: 10, borderWidth: 1, borderColor: '#DADCE0', borderRadius: 8, color: '#202124' }} />
                  </View>
                ))}
              </ScrollView>
              {plannedBudgetError ? <Text accessibilityRole="alert" style={{ color: '#B3261E' }}>{plannedBudgetError}</Text> : null}
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                <Pressable accessibilityRole="button" disabled={savingPlannedBudget} onPress={() => setPlannedBudgetDraft(null)} style={{ padding: 10 }}>
                  <Text style={{ fontWeight: '700', color: '#3C4043' }}>Hủy</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={savingPlannedBudget} onPress={savePlannedBudget}
                  style={{ padding: 10, borderRadius: 8, backgroundColor: WEB_THEME.accent }}>
                  <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>{savingPlannedBudget ? 'Đang lưu…' : 'Lưu dự định'}</Text>
                </Pressable>
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}

      {addActivitySlot && (
        <Modal transparent animationType="fade" onRequestClose={() => setAddActivitySlot(null)}>
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 16 }}>
            <View style={{ backgroundColor: '#FFFFFF', borderRadius: 16, padding: 20, gap: 12, width: '100%', maxWidth: 420, maxHeight: '90%' }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 16, fontWeight: '800' }}>{addActivitySlot.showCart ? 'Chọn địa điểm từ giỏ' : 'Thêm hoạt động'}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Đóng" hitSlop={10} onPress={() => setAddActivitySlot(null)}><X size={20} /></Pressable>
              </View>
              <Text style={{ fontSize: 13, color: '#5F6368' }}>Ngày {addActivitySlot.day} · {formatCalendarTime(addActivitySlot.minute)}</Text>
              {addActivitySlot.showCart ? (
                <>
                  <ScrollView style={{ flexGrow: 0, minHeight: 0 }} contentContainerStyle={{ gap: 8 }}>
                    {standbyList.length === 0 && <Text style={{ color: '#5F6368' }}>Giỏ chờ chưa có địa điểm.</Text>}
                    {standbyList.map((item) => {
                      const locked = Boolean(getLockUser(item));
                      return (
                        <Pressable key={item.id} accessibilityRole="button" disabled={locked} onPress={() => addFromCart(item.id, addActivitySlot)}
                          style={{ minHeight: 44, justifyContent: 'center', padding: 12, gap: 4, borderRadius: 8, backgroundColor: '#E8F0F2', opacity: locked ? 0.6 : 1 }}>
                          <Text style={{ color: BRAND_COLORS.primary, fontWeight: '700' }}>{item.name}</Text>
                          {!!item.address && <Text style={{ fontSize: 12, color: '#5F6368' }}>{item.address}</Text>}
                          {locked && <Text style={{ fontSize: 12, color: '#5F6368' }}>Thành viên khác đang thao tác</Text>}
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                  <Pressable accessibilityRole="button" onPress={() => setAddActivitySlot({ ...addActivitySlot, showCart: false })}
                    style={{ minHeight: 44, justifyContent: 'center' }}>
                    <Text style={{ color: BRAND_COLORS.primary, fontWeight: '700' }}>Quay lại</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  {[
                    { label: 'Thêm địa điểm từ link Google Maps', action: onOpenManualAdd },
                    { label: 'Thêm địa điểm từ ViVu Map', action: onBackToCollecting },
                  ].filter((option) => option.action).map(({ label, action }) => (
                    <Pressable key={label} accessibilityRole="button" onPress={() => { setAddActivitySlot(null); action?.(addActivitySlot); }}
                      style={{ padding: 12, borderRadius: 8, backgroundColor: '#E8F0F2' }}>
                      <Text style={{ color: BRAND_COLORS.primary, fontWeight: '700' }}>{label}</Text>
                    </Pressable>
                  ))}
                  <Pressable accessibilityRole="button" onPress={() => setAddActivitySlot({ ...addActivitySlot, showCart: true })}
                    style={{ padding: 12, borderRadius: 8, backgroundColor: '#E8F0F2' }}>
                    <Text style={{ color: BRAND_COLORS.primary, fontWeight: '700' }}>Thêm từ giỏ</Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        </Modal>
      )}

      {movingEvent && (
        <Modal transparent animationType="fade" onRequestClose={() => {
          if (confirmDeleteActivity) setConfirmDeleteActivity(false);
          else setMovingEvent(null);
        }}>
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: isDesktop ? 'center' : 'flex-end', alignItems: 'center' }}>
            {confirmDeleteActivity ? (
              <ConfirmModal
                visible
                title="Xóa hoạt động?"
                message={'Xóa “' + movingEvent.title + '” khỏi lịch? Khoản chi đã ghi vẫn nằm trong nhật ký.'}
                confirmText="Xóa hoạt động"
                isDestructive
                onCancel={() => setConfirmDeleteActivity(false)}
                onConfirm={() => {
                  deleteCalendarActivity(movingEvent);
                  setConfirmDeleteActivity(false);
                  setMovingEvent(null);
                }}
              />
            ) : <View style={{ width: '100%', maxWidth: 420, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 20, gap: 14 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: '#1B2420' }} numberOfLines={2}>{movingEvent.title}</Text>
                  <Text style={{ fontSize: 12, color: '#5F6368' }}>
                    {formatCalendarTime(eventStart(movingEvent))} · Ngày {movingEvent.dayNumber} · {movingEvent.durationMinutes} phút
                  </Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Đóng" onPress={() => setMovingEvent(null)} style={{ padding: 6 }}>
                  <X size={20} color="#5F6368" />
                </Pressable>
              </View>

              {!readOnly && isUserPro && !getLockUser(movingEvent) && (
                <>
                  {daysCount > 1 && (
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#3C4043' }}>Ngày</Text>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                        {Array.from({ length: daysCount }, (_, index) => index + 1).map((day) => (
                          <Pressable
                            key={day}
                            testID={'move-event-day-' + day}
                            accessibilityRole="button"
                            accessibilityState={{ selected: selectedMoveDay === day }}
                            onPress={() => setSelectedMoveDay(day)}
                            style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: selectedMoveDay === day ? '#1A73E8' : '#F1F3F4' }}
                          >
                            <Text style={{ fontSize: 12, fontWeight: '700', color: selectedMoveDay === day ? '#FFFFFF' : '#202124' }}>Ngày {day}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  )}
                  <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#3C4043' }}>Giờ bắt đầu (HH:mm)</Text>
                    <TextInput
                      value={moveTime}
                      testID="calendar-move-time"
                      accessibilityLabel="Giờ bắt đầu (HH:mm)"
                      placeholder="09:17"
                      maxLength={5}
                      selectTextOnFocus
                      onChangeText={(time) => {
                        setMoveTime(time);
                        setMoveTimeError('');
                      }}
                      onSubmitEditing={submitMoveTime}
                      style={{ padding: 10, borderWidth: 1, borderColor: '#DADCE0', borderRadius: 8, color: '#202124' }}
                    />
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#3C4043' }}>Giờ kết thúc (HH:mm)</Text>
                    <TextInput
                      testID="calendar-move-end-time"
                      accessibilityLabel="Giờ kết thúc (HH:mm)"
                      maxLength={5}
                      selectTextOnFocus
                      value={moveEndTime ?? formatCalendarTime(Math.min(MINUTES_PER_DAY, (parseCalendarTime(moveTime) ?? eventStart(movingEvent)) + movingEvent.durationMinutes))}
                      onChangeText={(time) => { setMoveEndTime(time); setMoveTimeError(''); }}
                      onSubmitEditing={submitMoveTime}
                      style={{ padding: 10, borderWidth: 1, borderColor: '#DADCE0', borderRadius: 8, color: '#202124' }}
                    />
                    {moveTimeError ? <Text accessibilityRole="alert" style={{ color: '#B3261E', fontSize: 12 }}>{moveTimeError}</Text> : null}
                  </View>
                  <Pressable accessibilityRole="button" testID="calendar-move-save" onPress={submitMoveTime}
                    style={{ padding: 10, borderRadius: 8, backgroundColor: BRAND_COLORS.primary }}>
                    <Text style={{ textAlign: 'center', fontSize: 13, fontWeight: '800', color: '#FFFFFF' }}>Lưu giờ</Text>
                  </Pressable>
                </>
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
                {!readOnly && isUserPro && !getLockUser(movingEvent) && (
                  <Pressable accessibilityRole="button" testID={'btn-return-to-cart-' + movingEvent.id} onPress={() => {
                    removeEventToStandby(movingEvent.id, true);
                    setMovingEvent(null);
                  }}>
                    <Text style={{ color: '#B45309', fontSize: 12, fontWeight: '700' }}>Về giỏ</Text>
                  </Pressable>
                )}
                {!readOnly && !getLockUser(movingEvent) && (
                  <Pressable accessibilityRole="button" onPress={() => setConfirmDeleteActivity(true)}>
                    <Text style={{ color: '#B3261E', fontSize: 12, fontWeight: '700' }}>Xóa hoạt động</Text>
                  </Pressable>
                )}
                {canEditBudget !== false && (
                  <Pressable accessibilityRole="button" onPress={() => {
                    const log = eventExpenseMap[movingEvent.id]?.logs[0];
                    setMovingEvent(null);
                    if (log) openEditExpenseLog(log);
                    else openAddExpenseModal(movingEvent.dayNumber, movingEvent.id);
                  }}>
                    <Text style={{ color: '#1A73E8', fontSize: 12, fontWeight: '700' }}>
                      {eventExpenseMap[movingEvent.id] ? 'Sửa chi tiêu' : '+ Ghi tiền'}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>}
          </KeyboardAvoidingView>
        </Modal>
      )}

      {/* ── FLOATING TOAST THÔNG BÁO TỐI ƯU HÓA LỊCH TRÌNH ── */}
      {toastMsg && (
        <View
          testID="workspace-toast"
          {...({ 'data-testid': 'workspace-toast' } as any)}
          style={{
            position: 'absolute',
            bottom: 28,
            left: 20,
            right: 20,
            alignItems: 'center',
            zIndex: 999999,
            pointerEvents: 'none' as any,
          }}
        >
          <View
            style={{
              backgroundColor: '#1E293B',
              borderRadius: 30,
              paddingVertical: 10,
              paddingHorizontal: 22,
              shadowColor: '#000',
              shadowOffset: { width: 0, height: 6 },
              shadowOpacity: 0.35,
              shadowRadius: 12,
              elevation: 12,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              borderWidth: 1,
              borderColor: 'rgba(255,255,255,0.15)',
            }}
          >
            <Sparkles size={16} color="#C084FC" />
            <Text
              testID="workspace-toast-text"
              {...({ 'data-testid': 'workspace-toast-text' } as any)}
              style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}
            >
              {toastMsg}
            </Text>
          </View>
        </View>
      )}

      {/* ── FLOATING GHOST PREVIEW CARD KHI KÉO THẢ TRÊN WEB DÙNG PORTAL TRÁNH LỆCH TOẠ ĐỘ ── */}
      {Platform.OS === 'web' && pointerDrag && typeof document !== 'undefined' && ReactDOM.createPortal(
        <div
          style={{
            position: 'fixed',
            left: pointerDrag.currentX - 105,
            top: pointerDrag.currentY - 30,
            width: 210,
            zIndex: 9999999,
            pointerEvents: 'none',
            backgroundColor: '#FFFFFF',
            border: '2px solid #1A73E8',
            borderRadius: 12,
            padding: '8px 12px',
            boxShadow: '0 14px 32px rgba(26,115,232,0.45)',
            transform: 'rotate(2.5deg) scale(1.04)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            transformOrigin: 'center center',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 13 }}>📍</span>
            <span
              style={{
                fontSize: 12,
                fontWeight: 800,
                color: '#1B2420',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {pointerDrag.type === 'standby'
                ? (pointerDrag.item as StandbyPlaceItem).name
                : (pointerDrag.item as CalendarEventItem).title}
            </span>
          </div>
          <div style={{ fontSize: 10, color: '#1A73E8', fontWeight: 700 }}>
            {hoveredMinute !== null
              ? `${pointerDrag.type === 'resize' ? 'Kết thúc lúc' : 'Thả vào'} ${formatCalendarTime(hoveredMinute)}`
              : hoveredCartZone
              ? '👉 Thả về Giỏ chờ'
              : hoveredDayTab
              ? `👉 Chuyển sang Ngày ${hoveredDayTab}`
              : 'Kéo đến giờ muốn đặt'}
          </div>
        </div>,
        document.body
      )}

    </View>
  );
}
