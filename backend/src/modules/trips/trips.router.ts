import { Router, Response } from 'express';
import crypto from 'crypto';
import { requireAuth } from '../../middleware/requireAuth';
import { createRateLimiter } from '../../middleware/rateLimiter';
import { getSupabaseUserClient, supabaseAdmin } from '../../config/supabase';
import { broadcastRealtime } from '../../utils/realtime';
import { getCityCoordinates, searchPlaces, PlaceCandidate, fetchCandidatePlacesForCity } from '../places/places.service';
import { filterSavedPlaceSuggestions, getPhanThietPoolScope } from '../places/phanThietPlaces';
import { getDefaultPlacesForCity } from '../places/defaultPlaces';
import { geocodeOnline } from '../places/geocoding.service';
import { getWeatherForecast } from '../weather/weather.service';
import { generateItinerary, adaptItinerary, generateAlternatives, chatWithItinerary, generateRichPlacesPool, buildRichPlacesFallback, generateDeterministicPlaceId, GeneratedItinerary } from '../ai/gemini.service';
import { getRelevantPartners, convertPartnersToPlaceCandidates, logPartnerEvent, normalizeCityName } from '../partners/partners.service';
import { getAnnualProUntil } from '../payment/annualPro';
import { scheduleSelectedPlaces, type CartCandidate } from './selectedCartSchedule';
import {
  TripStatus,
  TravelerType,
  UserRole,
  ChatMessageRole,
  QUOTA_CONFIG,
  AI_CANDIDATE_LIMITS,
  BUDGET_AUTO_SCALE_THRESHOLD,
  BUDGET_AUTO_SCALE_FACTOR,
  isUserPremium,
  getProCredits,
} from '../../constants';

const router = Router();

// State machine transition graph for trip lifecycle
export const VALID_TRIP_TRANSITIONS: Record<string, string[]> = {
  [TripStatus.DRAFT]: [TripStatus.ACTIVE, TripStatus.ARCHIVED],
  [TripStatus.ACTIVE]: [TripStatus.COMPLETED, TripStatus.ARCHIVED],
  [TripStatus.COMPLETED]: [TripStatus.ARCHIVED, TripStatus.ACTIVE],
  [TripStatus.ARCHIVED]: [TripStatus.ACTIVE]
};

// Bảng chữ cái mã mời: chữ in hoa + số, bỏ các ký tự dễ nhầm (I, L, O, 0, 1)
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const INVITE_CODE_LENGTH = 6;

// Hàm sinh "Mã tham gia" (VIVU-XXXXXX) bằng bộ sinh số ngẫu nhiên an toàn mật mã.
// Mã này đồng thời là invite_token nên phải đủ khó đoán (31^6 ≈ 887 triệu tổ hợp).
export function generateInviteCode(): string {
  let suffix = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    suffix += INVITE_CODE_ALPHABET[crypto.randomInt(INVITE_CODE_ALPHABET.length)];
  }
  return `VIVU-${suffix}`;
}

// Helper: Kiểm tra định dạng mã mời ViVu (không phân biệt hoa thường).
// Vẫn chấp nhận mã cũ 3 chữ số (VIVU-123) đã phát hành trước đây.
export function isValidVivuCode(code: any): boolean {
  return typeof code === 'string' && /^VIVU-[0-9A-Z]{3,}$/i.test(code.trim());
}

// Sinh mã mời chưa tồn tại trong DB (thử lại khi trùng). Lỗi truy vấn → vẫn trả mã vừa sinh (xác suất trùng rất nhỏ).
async function generateUniqueInviteCode(maxAttempts = 5): Promise<string> {
  let code = generateInviteCode();
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const [byInvite, byCode] = await Promise.all([
        supabaseAdmin.from('trips').select('id').contains('preferences', { pending_invites: [{ invite_token: code }] }).limit(1).maybeSingle(),
        supabaseAdmin.from('trips').select('id').eq('preferences->>invite_code', code).limit(1).maybeSingle(),
      ]);
      if (byInvite.error || byCode.error) return code;
      if (!byInvite.data && !byCode.data) return code;
    } catch (_) {
      return code;
    }
    code = generateInviteCode();
  }
  return code;
}

/**
 * Chuẩn hoá đầu vào PUT /join/:token: lấy đoạn cuối nếu là URL, bỏ query/hash.
 * Mã VIVU → in hoa (so khớp không phân biệt hoa thường); token hex cũ → giữ nguyên (phân biệt hoa thường).
 */
export function normalizeJoinInput(raw: any): { value: string; isVivuCode: boolean } {
  let value = String(raw ?? '').trim();
  if (value.includes('/')) value = value.split('/').pop()!.trim();
  value = value.split(/[?#]/)[0].trim();
  if (isValidVivuCode(value)) return { value: value.toUpperCase(), isVivuCode: true };
  return { value, isVivuCode: false };
}

// So khớp mã/token mời: mã VIVU không phân biệt hoa thường, token hex cũ so khớp chính xác
export function inviteValueMatches(stored: any, input: string): boolean {
  if (typeof stored !== 'string' || !stored || !input) return false;
  const s = stored.trim();
  if (isValidVivuCode(s) && isValidVivuCode(input)) return s.toUpperCase() === input.trim().toUpperCase();
  return s === input;
}

/**
 * Chọn mã tham gia đang hiệu lực từ preferences: ưu tiên preferences.invite_code (nếu lời mời tương ứng chưa hết hạn),
 * sau đó là lời mời pending đầu tiên còn hạn có mã dạng VIVU. Không có → null.
 */
export function pickActiveInviteCode(prefs: Record<string, any>, now: Date = new Date()): string | null {
  const pending = Array.isArray(prefs.pending_invites) ? prefs.pending_invites : [];
  const isExpired = (inv: any) => Boolean(inv?.expires_at) && new Date(inv.expires_at) <= now;
  if (isValidVivuCode(prefs.invite_code)) {
    const code = String(prefs.invite_code).trim().toUpperCase();
    const entry = pending.find((inv: any) => inviteValueMatches(inv?.invite_code, code) || inviteValueMatches(inv?.invite_token, code));
    if (!entry || !isExpired(entry)) return code;
  }
  for (const inv of pending) {
    if (isExpired(inv)) continue;
    const candidate = isValidVivuCode(inv?.invite_code) ? inv.invite_code : (isValidVivuCode(inv?.invite_token) ? inv.invite_token : null);
    if (candidate) return String(candidate).trim().toUpperCase();
  }
  return null;
}

/**
 * Chuẩn bị invite_code + pending_invites khi tạo/cập nhật chuyến đi: giữ lời mời cũ, tái dùng mã VIVU còn hạn;
 * nếu chưa có thì thêm lời mời mới với `newCode` lên đầu danh sách (hạn 30 ngày).
 */
export function seedTripInvites(existingPrefsRaw: any, userId: string, newCode: string, now: Date = new Date()): { invite_code: string; pending_invites: any[] } {
  const existingPrefs = asObject(existingPrefsRaw);
  const existingPending: any[] = Array.isArray(existingPrefs.pending_invites) ? existingPrefs.pending_invites : [];
  const activeCode = pickActiveInviteCode(existingPrefs, now);
  if (activeCode) return { invite_code: activeCode, pending_invites: existingPending };
  return {
    invite_code: newCode,
    pending_invites: [{
      invite_token: newCode,
      invite_code: newCode,
      invited_by: userId,
      role: 'editor',
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()
    }, ...existingPending]
  };
}

// Rate limiter cho gia nhập bằng mã/link (chống dò mã): 10 lần / 5 phút / người dùng
const joinTripLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 10,
  message: 'Bạn đã thử nhập mã tham gia quá nhiều lần. Vui lòng chờ 5 phút rồi thử lại.'
});

// Rate limiter for AI trip generation (10 requests per minute per user/IP)
const aiGenerationLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  message: 'Bạn đã gửi quá nhiều yêu cầu tạo lịch trình. Vui lòng chờ 1 phút trước khi tiếp tục.'
});

// Rate limiter for AI chat and adaptations (30 requests per minute per user/IP)
const aiChatLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: 'Bạn đã gửi tin nhắn quá nhanh. Vui lòng chờ 1 phút trước khi tiếp tục.'
});

// Helper: Kiểm tra quyền Pro của chuyến đi dựa trên bản ghi database chính chủ.
// Tuyệt đối không tin cậy req.body, cờ use_pro_workspace đơn thuần hay số dư ví/credits của tài khoản.
export function isTripProEntitled(trip: any): boolean {
  if (!trip || !trip.preferences) return false;
  return Boolean(
    trip.preferences.is_ai_pro === true ||
    trip.preferences.ai_tier === 'pro'
  );
}

export function buildCreatedTripResponse(savedTrip: any, refreshedTrip: any, preferences: any, days: any[], isAiPro: boolean, quotaDeducted: boolean): any {
  if (!savedTrip || typeof savedTrip.id !== 'string' || !savedTrip.id.trim()) throw new Error('Không nhận được mã chuyến đi sau khi lưu.');
  const trip = refreshedTrip?.id === savedTrip.id ? refreshedTrip : savedTrip;
  const finalPreferences = {
    ...preferences,
    ...(trip.preferences || {}),
    is_ai_pro: isAiPro,
    ai_tier: isAiPro ? 'pro' : 'standard',
    use_local_data: isAiPro,
    pro_credit_consumed: isAiPro && Boolean(quotaDeducted || preferences?.pro_credit_consumed || trip.preferences?.pro_credit_consumed),
    quota_consumed: !isAiPro && Boolean(quotaDeducted || preferences?.quota_consumed || trip.preferences?.quota_consumed)
  };
  return {
    ...savedTrip,
    ...trip,
    preferences: finalPreferences,
    invite_code: finalPreferences.invite_code,
    invite_token: finalPreferences.invite_code,
    is_ai_pro: isAiPro,
    days
  };
}

// Middleware requirePremium: kiểm tra quyền Pro của chuyến đi Pro (bắt buộc trip Pro)
const requirePremium = async (req: any, res: any, next: any) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.isAdmin) return next();

    // Nếu route có :id (tripId), kiểm tra chuyến đi có phải là chuyến Pro không
    const tripId = req.params?.id;
    if (tripId) {
      const { data: trip } = await supabaseAdmin
        .from('trips')
        .select('preferences')
        .eq('id', tripId)
        .maybeSingle();

      if (!trip) {
        return res.status(404).json({ error: 'Trip not found' });
      }

      if (isTripProEntitled(trip)) {
        return next();
      }

      return res.status(403).json({
        error: 'Tính năng chỉ dành cho chuyến đi Pro',
        requires_upgrade: true,
        requires_premium: true
      });
    }

    return res.status(403).json({
      error: 'Tính năng chỉ dành cho chuyến đi Pro',
      requires_upgrade: true,
      requires_premium: true
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// Source tracking and balance changes must commit together; no nonatomic fallback.
export async function deductTripQuota(userId: string, isAiPro: boolean, existingDraftTrip: any, tripId: string, profile: any): Promise<{ success: boolean; deducted?: boolean; error?: string; status?: number; code?: string; safeToDelete?: boolean }> {
  const { data, error } = await supabaseAdmin.rpc('consume_trip_wallet', { p_user_id: userId, p_trip_id: tripId, p_is_pro: isAiPro });
  if (!error && typeof data?.deducted === 'boolean') return { success: true, deducted: data.deducted };
  if (!error) return { success: false, status: 500, error: 'Chưa xác nhận được giao dịch ví lượt. Vui lòng thử lại chuyến đi đã lưu.' };
  if (error.code === 'PGRST202') return { success: false, safeToDelete: true, status: 503, code: 'WALLET_MIGRATION_REQUIRED', error: 'Chưa cập nhật cơ sở dữ liệu ví lượt. Quản trị viên cần chạy migration 20261014_three_wallets.sql.' };
  const empty = error.message.includes('NO_');
  return { success: false, safeToDelete: empty, status: empty ? 403 : 500, error: empty ? 'Bạn không còn lượt khả dụng cho chuyến đi này.' : 'Không thể xác nhận giao dịch ví lượt. Vui lòng thử lại chuyến đi đã lưu.' };
}

export async function rollbackTripQuota(userId: string, isAiPro: boolean, tripId?: string | null): Promise<boolean> {
  if (!tripId) return false;
  const { error } = await supabaseAdmin.rpc('refund_trip_wallet', { p_user_id: userId, p_trip_id: tripId });
  if (error) console.error('[RollbackQuota] Không thể hoàn lượt nguyên tử; giữ dấu trừ lượt để đối soát:', error.message, { tripId });
  return !error;
}
// Chuẩn hoá jsonb về object thuần (cột preferences có default '[]'::jsonb nên có thể là mảng/null)
export function asObject(value: any): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// Lấy tên hiển thị + avatar của user cho payload realtime/activity
async function getProfileDisplay(userId: string | null | undefined): Promise<{ display_name: string | null; avatar_url: string | null }> {
  if (!userId) return { display_name: null, avatar_url: null };
  try {
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('full_name, email, avatar_url')
      .eq('id', userId)
      .maybeSingle();
    return {
      display_name: profile?.full_name || profile?.email?.split('@')[0] || 'Thành viên',
      avatar_url: profile?.avatar_url || null,
    };
  } catch (_) {
    return { display_name: 'Thành viên', avatar_url: null };
  }
}

// Phát sự kiện thay đổi thành viên trên kênh trip:${tripId} (không bao giờ throw)
async function broadcastMembersUpdated(
  tripId: string,
  reason: 'joined' | 'left' | 'removed' | 'invite_created',
  userId: string | null
) {
  const { display_name } = await getProfileDisplay(userId);
  await broadcastRealtime(`trip:${tripId}`, 'members_updated', {
    tripId,
    reason,
    user_id: userId || null,
    display_name,
    at: Date.now(),
  });
}

/**
 * Cập nhật bản ghi trips với optimistic concurrency theo cột updated_at (trigger set now() mỗi lần update).
 * compute() nhận bản ghi mới đọc và trả về patch cần ghi; nếu có người khác ghi chen giữa thì đọc lại & tính lại.
 */
export async function updateTripOptimistic<T = undefined>(
  tripId: string,
  columns: string,
  compute: (trip: any) => { patch: Record<string, any>; result?: T },
  opts: { initialTrip?: any; maxRetries?: number } = {}
): Promise<{ ok: true; trip: any; result?: T } | { ok: false; reason: 'not_found' | 'conflict' }> {
  const maxRetries = opts.maxRetries ?? 6;
  let trip: any = opts.initialTrip && opts.initialTrip.updated_at !== undefined ? opts.initialTrip : null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (!trip) {
      const { data, error } = await supabaseAdmin
        .from('trips')
        .select(columns.includes('updated_at') ? columns : `${columns}, updated_at`)
        .eq('id', tripId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return { ok: false, reason: 'not_found' };
      trip = data;
    }

    const { patch, result } = compute(trip);
    let query: any = supabaseAdmin
      .from('trips')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', tripId);
    query = trip.updated_at ? query.eq('updated_at', trip.updated_at) : query.is('updated_at', null);
    const { data: updatedRows, error: updateErr } = await query.select('id');
    if (updateErr) throw updateErr;
    if (Array.isArray(updatedRows) && updatedRows.length > 0) {
      return { ok: true, trip, result };
    }

    // Xung đột ghi đồng thời: chờ ngắn có jitter rồi đọc lại
    trip = null;
    if (attempt < maxRetries) {
      await new Promise(r => setTimeout(r, 15 + Math.floor(Math.random() * 40) * (attempt + 1)));
    }
  }
  return { ok: false, reason: 'conflict' };
}

// Ghi activity log + broadcast new_activity. Không bao giờ throw — không để lỗi log break main flow.
const logActivity = async (tripId: string, userId: string, actionType: string, itemTitle?: string | null, itemId?: string | null, detail?: any) => {
  try {
    const [insertRes, profile] = await Promise.all([
      supabaseAdmin
        .from('trip_activity_log')
        .insert({
          trip_id: tripId,
          user_id: userId,
          action_type: actionType,
          item_title: itemTitle || null,
          item_id: itemId || null,
          detail: detail || null,
        })
        .select('id, trip_id, user_id, action_type, item_title, item_id, detail, created_at')
        .single(),
      getProfileDisplay(userId),
    ]);
    if (insertRes.error || !insertRes.data) return;
    // Không await broadcast để không làm chậm response
    void broadcastRealtime(`trip:${tripId}`, 'new_activity', {
      ...insertRes.data,
      display_name: profile.display_name,
      avatar_url: profile.avatar_url,
    });
  } catch (e) {
    // silent fail — không để lỗi log break main flow
  }
};

function deduplicatePlaces(places: PlaceCandidate[]): PlaceCandidate[] {
  const seen = new Set<string>();
  return places.filter(p => {
    if (!p.google_place_id) return true;
    if (seen.has(p.google_place_id)) return false;
    seen.add(p.google_place_id);
    return true;
  });
}

function formatTimeForDb(timeStr?: string | null): string | null {
  if (!timeStr) return null;
  const clean = timeStr.trim();
  // Khớp định dạng HH:MM hoặc HH:MM:SS đầu tiên (an toàn với các dải giờ như "18:00-19:00" hoặc "18:00 - 20:00")
  const match = clean.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (match) {
    const hh = match[1].padStart(2, '0');
    const mm = match[2].padStart(2, '0');
    const ss = match[3] ? match[3].padStart(2, '0') : '00';
    return `${hh}:${mm}:${ss}`;
  }
  return null;
}

function parseOptionalCost(value: unknown, allowShorthand = true): number | null {
  if (value === undefined || value === null || value === '') return null;

  let parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;

  // Tự động quy đổi đơn vị: Nếu AI hoặc người dùng nhập tắt (VD: 50 thay vì 50,000đ), nhân hệ số 1,000
  if (allowShorthand && parsed > 0 && parsed < BUDGET_AUTO_SCALE_THRESHOLD) {
    parsed = parsed * BUDGET_AUTO_SCALE_FACTOR;
  }

  return Math.max(0, Math.round(parsed));
}

// GET /api/trips - List all trips of the current user (owned + collaborated)
router.get('/', requireAuth, async (req: any, res: Response) => {
  try {
    const currentUserId = req.user!.id;

    // 1. Lấy danh sách trip_id mà user là collaborator
    const { data: collabRows } = await supabaseAdmin
      .from('trip_collaborators')
      .select('trip_id')
      .eq('user_id', currentUserId);

    const collabTripIds = (collabRows || []).map((c: any) => c.trip_id).filter(Boolean);

    // 2. Query trips: hoặc do user tạo, hoặc nằm trong collabTripIds
    let tripsQuery = supabaseAdmin
      .from('trips')
      .select('*');

    if (collabTripIds.length > 0) {
      tripsQuery = tripsQuery.or(`user_id.eq.${currentUserId},id.in.(${collabTripIds.join(',')})`);
    } else {
      tripsQuery = tripsQuery.eq('user_id', currentUserId);
    }

    const { data: trips, error } = await tripsQuery.order('created_at', { ascending: false });

    if (error) throw error;

    const allTripIds = (trips || []).map((t: any) => t.id);
    const collabsByTripId: Record<string, number> = {};
    if (allTripIds.length > 0) {
      const { data: allCollabs } = await supabaseAdmin
        .from('trip_collaborators')
        .select('trip_id')
        .in('trip_id', allTripIds);

      if (allCollabs) {
        for (const c of allCollabs) {
          collabsByTripId[c.trip_id] = (collabsByTripId[c.trip_id] || 0) + 1;
        }
      }
    }

    const mappedTrips = (trips || []).map((t: any) => {
      const count = collabsByTripId[t.id] || 0;
      return {
        ...t,
        is_ai_pro: Boolean(t.preferences?.is_ai_pro || t.preferences?.ai_tier === 'pro'),
        is_shared: count > 0,
        member_count: count + 1,
        is_owner: t.user_id === currentUserId
      };
    });
    return res.json(mappedTrips);
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to retrieve trips', details: error.message });
  }
});

// GET /api/trips/chat - Lấy lịch sử trò chuyện chung
router.get('/chat', requireAuth, async (req: any, res: Response) => {
  try {
    const { data: messages, error } = await supabaseAdmin
      .from('trip_chat_messages')
      .select('role, content, created_at')
      .is('trip_id', null)
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: true });

    if (error) throw error;

    return res.json({
      success: true,
      messages: messages || []
    });
  } catch (err: any) {
    console.warn('[GetGeneralChatHistory] Error:', err.message);
    return res.json({ success: true, messages: [] });
  }
});

// PUT /api/trips/join/:token — Gia nhập qua link mời / mã tham gia
router.put('/join/:token', requireAuth, joinTripLimiter, async (req: any, res: Response) => {
  try {
    const userId = req.user!.id;
    const { value: inputToken, isVivuCode } = normalizeJoinInput(req.params.token);

    if (!inputToken) {
      return res.status(400).json({ error: 'Mã tham gia không được để trống' });
    }

    // 1. Tìm trip bằng truy vấn có mục tiêu (jsonb containment / ->>), không quét toàn bảng.
    //    Mã VIVU đã được in hoa; token hex cũ giữ nguyên giá trị (phân biệt hoa thường).
    const selectCols = 'id, user_id, preferences';
    const lookups: Array<() => any> = [
      () => supabaseAdmin.from('trips').select(selectCols).contains('preferences', { pending_invites: [{ invite_token: inputToken }] }).limit(1).maybeSingle(),
      () => supabaseAdmin.from('trips').select(selectCols).contains('preferences', { pending_invites: [{ invite_code: inputToken }] }).limit(1).maybeSingle(),
      () => supabaseAdmin.from('trips').select(selectCols).eq('preferences->>invite_code', inputToken).limit(1).maybeSingle(),
      () => supabaseAdmin.from('trips').select(selectCols).eq('preferences->>invite_token', inputToken).limit(1).maybeSingle(),
    ];
    // Token hex cũ không bao giờ là invite_code → bỏ qua 2 truy vấn theo mã
    const activeLookups = isVivuCode ? lookups : [lookups[0], lookups[3]];

    let foundTrip: any = null;
    for (const run of activeLookups) {
      const { data, error } = await run();
      if (error) {
        return res.status(500).json({ error: 'Lỗi truy vấn dữ liệu chuyến đi' });
      }
      if (data) { foundTrip = data; break; }
    }

    let foundInvite: any = null;
    if (foundTrip) {
      const prefs = asObject(foundTrip.preferences);
      const pending = Array.isArray(prefs.pending_invites) ? prefs.pending_invites : [];
      foundInvite = pending.find((p: any) => inviteValueMatches(p?.invite_token, inputToken) || inviteValueMatches(p?.invite_code, inputToken)) || null;
      if (!foundInvite && (inviteValueMatches(prefs.invite_code, inputToken) || inviteValueMatches(prefs.invite_token, inputToken))) {
        // Mã/token chia sẻ cấp chuyến đi (preferences.invite_code / invite_token) — GET shared-cart cũng chấp nhận
        foundInvite = {
          invite_token: inputToken,
          invite_code: isVivuCode ? inputToken : undefined,
          role: 'editor',
          invited_by: foundTrip.user_id,
          // Token chia sẻ không có hạn riêng trừ khi preferences khai báo invite_expires_at
          expires_at: prefs.invite_expires_at || '9999-12-31T23:59:59.000Z',
          is_shared_token: true
        };
      }
    }

    // 2. Nếu không tìm thấy -> 404
    if (!foundTrip || !foundInvite) {
      return res.status(404).json({ error: 'Mã hoặc link mời không hợp lệ hoặc đã hết hạn' });
    }

    // Kiểm tra hết hạn nếu có
    if (foundInvite.expires_at && new Date(foundInvite.expires_at) < new Date()) {
      return res.status(410).json({ error: 'Mã hoặc link mời đã hết hạn' });
    }

    // Kiểm tra chuyến đi có phải là chuyến Pro không trước khi cho phép gia nhập
    if (!isTripProEntitled(foundTrip) && !req.isAdmin) {
      return res.status(403).json({
        error: 'Tính năng nhóm chỉ dành cho chuyến đi Pro',
        requires_upgrade: true,
        requires_premium: true
      });
    }

    const tripId = foundTrip.id;

    // 3. Owner mở link mời của chính mình: trả 200 để frontend điều hướng bình thường
    if (foundTrip.user_id === userId) {
      return res.json({ already_member: true, is_owner: true, trip_id: tripId, message: 'Bạn là chủ chuyến đi này' });
    }

    // 4. Check user chưa là member
    const { data: existingMember } = await supabaseAdmin
      .from('trip_collaborators')
      .select('id')
      .eq('trip_id', tripId)
      .eq('user_id', userId)
      .maybeSingle();

    if (existingMember) {
      return res.json({ already_member: true, trip_id: tripId, message: 'Bạn đã là thành viên của chuyến đi này' });
    }

    // 5. Check trip chưa đủ 5 người: đếm trip_collaborators (tối đa 4 người + 1 owner = 5)
    const { count: acceptedCount, error: countError } = await supabaseAdmin
      .from('trip_collaborators')
      .select('id', { count: 'exact', head: true })
      .eq('trip_id', tripId);

    if (countError) throw countError;

    if ((acceptedCount ?? 0) >= 4) {
      return res.status(400).json({ error: 'Chuyến đi đã đủ 5 thành viên' });
    }

    // 6. INSERT vào trip_collaborators
    const { error: insertError } = await supabaseAdmin
      .from('trip_collaborators')
      .insert({
        trip_id: tripId,
        user_id: userId,
        role: foundInvite.role || 'editor',
        invited_by: foundInvite.invited_by || foundTrip.user_id
      });

    if (insertError) throw insertError;

    // 7. Xóa lời mời đã dùng (khớp theo token HOẶC mã) khỏi pending_invites nếu chuyến đi đã đủ 5 người (4 collaborators)
    if ((acceptedCount ?? 0) + 1 >= 4 && !foundInvite.is_shared_token) {
      try {
        await updateTripOptimistic(tripId, 'id, preferences, updated_at', (fresh) => {
          const freshPrefs = asObject(fresh.preferences);
          const updatedInvites = (Array.isArray(freshPrefs.pending_invites) ? freshPrefs.pending_invites : []).filter(
            (inv: any) => !inviteValueMatches(inv?.invite_token, inputToken) && !inviteValueMatches(inv?.invite_code, inputToken)
          );
          return { patch: { preferences: { ...freshPrefs, pending_invites: updatedInvites } } };
        });
      } catch (e: any) {
        console.warn('[JoinTrip] Không thể xóa invite_token đã dùng:', e.message);
      }
    }

    // Auto-log activity + báo cho các thành viên đang mở chuyến đi
    await logActivity(tripId, userId, 'join_trip', null, null, { role: foundInvite.role || 'editor' });
    await broadcastMembersUpdated(tripId, 'joined', userId);

    // 8. Return
    return res.json({
      trip_id: tripId,
      role: foundInvite.role || 'editor',
      message: 'Tham gia thành công'
    });
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to join trip', details: error.message });
  }
});

// POST /api/trips/:id/collaborators — Tạo link mời (owner + Pro only)
router.post('/:id/collaborators', requireAuth, requirePremium, async (req: any, res: Response) => {
  try {
    const tripId = req.params.id;
    const userId = req.user!.id;

    // 1. Lấy trip, check trip.user_id === req.user.id (phải là owner)
    const { data: trip, error: tripError } = await supabaseAdmin
      .from('trips')
      .select('id, user_id, preferences')
      .eq('id', tripId)
      .single();

    if (tripError || !trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    if (trip.user_id !== userId) {
      return res.status(403).json({ error: 'Chỉ chủ chuyến đi mới có quyền tạo link mời' });
    }

    // 2. Check quyền Pro: trip phải là chuyến Pro
    const isTripPro = isTripProEntitled(trip);
    if (!isTripPro && !req.isAdmin) {
      return res.status(403).json({
        error: 'Tính năng chỉ dành cho chuyến đi Pro',
        requires_upgrade: true,
        requires_premium: true
      });
    }

    // 3. Đếm số member đã tham gia: count < 4
    const { count: acceptedCount, error: countError } = await supabaseAdmin
      .from('trip_collaborators')
      .select('id', { count: 'exact', head: true })
      .eq('trip_id', tripId);

    if (countError) throw countError;

    const now = new Date();

    if ((acceptedCount ?? 0) >= 4) {
      return res.status(400).json({ error: 'Chuyến đi đã đạt số lượng thành viên tối đa (5 người bao gồm chủ chuyến đi)' });
    }

    // 4. Luôn sinh mã mới dạng VIVU-XXXXXX khi người dùng bấm tạo mã mới
    const invite_code = await generateUniqueInviteCode();
    const invite_token = invite_code;
    const expires_at = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const newInvite = {
      invite_token,
      invite_code,
      invited_by: userId,
      role: 'editor',
      created_at: now.toISOString(),
      expires_at
    };

    // 5. Cập nhật vào trip.preferences.pending_invites (merge trên bản đọc mới nhất, chống ghi đè đồng thời):
    //    đưa mã mới lên đầu, bỏ lời mời hết hạn và đặt mã mới làm preferences.invite_code
    const inviteUpdate = await updateTripOptimistic(tripId, 'id, preferences, updated_at', (fresh) => {
      const freshPrefs = asObject(fresh.preferences);
      const currentInvites = Array.isArray(freshPrefs.pending_invites) ? freshPrefs.pending_invites : [];
      const activeInvites = currentInvites.filter(
        (inv: any) => new Date(inv.expires_at) > now && inv.invite_token !== invite_token && inv.invite_code !== invite_code
      );
      return { patch: { preferences: { ...freshPrefs, invite_code, pending_invites: [newInvite, ...activeInvites] } } };
    });
    if (!inviteUpdate.ok) {
      return res.status(inviteUpdate.reason === 'not_found' ? 404 : 409).json({
        error: inviteUpdate.reason === 'not_found' ? 'Trip not found' : 'Chuyến đi đang được cập nhật đồng thời, vui lòng thử lại'
      });
    }

    await broadcastMembersUpdated(tripId, 'invite_created', userId);

    // 6. Return
    const frontendBaseUrl = (process.env.FRONTEND_URL || 'https://vivuai.vercel.app').replace(/\/+$/, '');
    return res.json({
      invite_token,
      invite_code,
      invite_url: `vivuplanner://join/${invite_token}`,
      invite_web_url: `${frontendBaseUrl}/join/${invite_token}`,
      expires_in_days: 30
    });
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to create collaborator invite', details: error.message });
  }
});

// GET /api/trips/:id/collaborators — Danh sách thành viên
router.get('/:id/collaborators', requireAuth, async (req: any, res: Response) => {
  try {
    const tripId = req.params.id;
    const userId = req.user!.id;
    const isAdmin = req.isAdmin === true || req.user?.role === 'admin';

    // 1. Check user có quyền xem trip (owner hoặc collaborator): query trip + trip_collaborators
    const { data: trip, error: tripError } = await supabaseAdmin
      .from('trips')
      .select('id, user_id, preferences')
      .eq('id', tripId)
      .single();

    if (tripError || !trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    const isOwner = trip.user_id === userId;
    let isCollaborator = false;

    if (!isOwner && !isAdmin) {
      const { data: collab } = await supabaseAdmin
        .from('trip_collaborators')
        .select('id')
        .eq('trip_id', tripId)
        .eq('user_id', userId)
        .maybeSingle();

      if (collab) isCollaborator = true;
    }

    if (!isOwner && !isAdmin && !isCollaborator) {
      return res.status(403).json({ error: 'Bạn không có quyền xem danh sách thành viên chuyến đi này' });
    }

    // 2. Lấy owner info từ profiles
    const { data: ownerProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, avatar_url, is_premium, premium_until')
      .eq('id', trip.user_id)
      .maybeSingle();

    const owner = {
      user_id: trip.user_id,
      display_name: ownerProfile?.full_name || 'Chủ chuyến đi',
      avatar_url: ownerProfile?.avatar_url || null,
      is_premium: isUserPremium(ownerProfile)
    };

    // 3. Lấy tất cả collaborators đã tham gia
    const { data: collabs, error: collabsError } = await supabaseAdmin
      .from('trip_collaborators')
      .select('id, user_id, role, created_at')
      .eq('trip_id', tripId)
      .order('created_at', { ascending: true });

    if (collabsError) throw collabsError;

    const userIds = (collabs || []).map((c: any) => c.user_id).filter(Boolean);
    const profileMap = new Map<string, any>();
    if (userIds.length > 0) {
      const { data: profiles } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, avatar_url, is_premium')
        .in('id', userIds);
      (profiles || []).forEach((p: any) => profileMap.set(p.id, p));
    }

    const acceptedMembers = (collabs || []).map((c: any) => {
      const memberProf = profileMap.get(c.user_id);
      return {
        id: c.id,
        user_id: c.user_id,
        display_name: memberProf?.full_name || 'Thành viên',
        avatar_url: memberProf?.avatar_url || null,
        role: c.role || 'editor',
        accepted_at: c.created_at,
        is_pending: false
      };
    });

    // 4. Lấy pending invites từ preferences
    const now = new Date();
    const tripPrefs = asObject(trip.preferences);
    let currentInvites: any[] = Array.isArray(tripPrefs.pending_invites) ? [...tripPrefs.pending_invites] : [];
    let activeInviteCode: string | null = pickActiveInviteCode(tripPrefs, now);

    // Chuyến đi Pro cũ chỉ có token hex (chưa có mã VIVU còn hạn) hoặc invite_code lệch: chỉ owner/admin mới được
    // nâng cấp (ghi DB) — merge trên bản đọc mới nhất bằng optimistic concurrency. Người xem khác chỉ nhận mã hiện có.
    const needsUpgrade = !activeInviteCode || tripPrefs.invite_code !== activeInviteCode;
    if (needsUpgrade && (isOwner || isAdmin) && (isTripProEntitled(trip) || isAdmin)) {
      try {
        const generatedCode = activeInviteCode ? null : await generateUniqueInviteCode();
        const upgrade = await updateTripOptimistic<{ code: string; invites: any[] }>(tripId, 'id, preferences, updated_at', (fresh) => {
          const freshPrefs = asObject(fresh.preferences);
          const freshInvites: any[] = Array.isArray(freshPrefs.pending_invites) ? [...freshPrefs.pending_invites] : [];
          // Có thể người khác đã tạo mã giữa chừng → ưu tiên mã còn hạn trên bản mới nhất
          let code = pickActiveInviteCode(freshPrefs, now);
          if (!code) {
            code = generatedCode || generateInviteCode();
            freshInvites.unshift({
              invite_token: code,
              invite_code: code,
              invited_by: fresh.user_id || trip.user_id,
              role: 'editor',
              created_at: now.toISOString(),
              expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
            });
          }
          return {
            patch: { preferences: { ...freshPrefs, invite_code: code, pending_invites: freshInvites } },
            result: { code, invites: freshInvites }
          };
        });
        if (upgrade.ok && upgrade.result) {
          activeInviteCode = upgrade.result.code;
          currentInvites = upgrade.result.invites;
        }
      } catch (e: any) {
        console.warn('[GetCollaborators] Không thể nâng cấp mã tham gia:', e.message);
      }
    }

    const pendingMembers = currentInvites
      .filter((inv: any) => new Date(inv.expires_at) > now)
      .map((inv: any) => ({
        id: inv.invite_token || inv.invite_code,
        user_id: null,
        display_name: null,
        avatar_url: null,
        role: inv.role || 'editor',
        accepted_at: null,
        is_pending: true,
        invite_token: inv.invite_token || inv.invite_code,
        invite_code: inv.invite_code || inv.invite_token
      }));

    const allMembers = [...acceptedMembers, ...pendingMembers];

    // 5. Return
    return res.json({
      owner,
      members: allMembers,
      invite_code: activeInviteCode,
      invite_token: activeInviteCode,
      total_count: 1 + acceptedMembers.length,
      max_members: 5
    });
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to retrieve collaborators', details: error.message });
  }
});

// DELETE /api/trips/:id/collaborators/:uid — Kick hoặc tự rời (hỗ trợ xóa theo user_id, collaborator id hoặc invite_token)
router.delete('/:id/collaborators/:uid', requireAuth, async (req: any, res: Response) => {
  try {
    const tripId = req.params.id;
    const targetUid = req.params.uid;
    const currentUserId = req.user!.id;
    const isAdmin = req.isAdmin === true || req.user?.role === 'admin';

    // 1. Cho phép nếu: owner của trip (trip.user_id === req.user.id) HOẶC user tự rời (:uid === req.user.id) HOẶC admin
    const { data: trip, error: tripError } = await supabaseAdmin
      .from('trips')
      .select('id, user_id, preferences')
      .eq('id', tripId)
      .single();

    if (tripError || !trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    const isOwner = trip.user_id === currentUserId;
    const isSelf = targetUid === currentUserId;

    // Check nếu targetUid là invite_token hoặc invite_code trong pending_invites (mã VIVU không phân biệt hoa thường)
    const tripPrefs = asObject(trip.preferences);
    const currentInvites = Array.isArray(tripPrefs.pending_invites) ? tripPrefs.pending_invites : [];
    const targetInviteValue = isValidVivuCode(targetUid) ? String(targetUid).trim().toUpperCase() : String(targetUid || '');
    const isTargetInvite = (inv: any) => inviteValueMatches(inv?.invite_token, targetInviteValue) || inviteValueMatches(inv?.invite_code, targetInviteValue);
    const matchInvite = currentInvites.find(isTargetInvite);

    if (matchInvite) {
      if (!isOwner && !isAdmin) {
        return res.status(403).json({ error: 'Chỉ chủ chuyến đi mới có quyền hủy link mời' });
      }
      const revokeResult = await updateTripOptimistic(tripId, 'id, preferences, updated_at', (fresh) => {
        const freshPrefs = asObject(fresh.preferences);
        const freshInvites = Array.isArray(freshPrefs.pending_invites) ? freshPrefs.pending_invites : [];
        const remainingInvites = freshInvites.filter((inv: any) => !isTargetInvite(inv));
        const nextPrefs: Record<string, any> = { ...freshPrefs, pending_invites: remainingInvites };
        // Mã cấp chuyến đi trùng mã vừa hủy → chuyển sang mã còn hạn khác (hoặc bỏ) để mã đã hủy không còn dùng được
        if (inviteValueMatches(freshPrefs.invite_code, targetInviteValue)) {
          const nextCode = pickActiveInviteCode({ pending_invites: remainingInvites });
          if (nextCode) nextPrefs.invite_code = nextCode; else delete nextPrefs.invite_code;
        }
        return { patch: { preferences: nextPrefs } };
      });
      if (!revokeResult.ok) {
        return res.status(revokeResult.reason === 'not_found' ? 404 : 409).json({
          error: revokeResult.reason === 'not_found' ? 'Trip not found' : 'Chuyến đi đang được cập nhật đồng thời, vui lòng thử lại'
        });
      }

      return res.json({ message: 'Đã hủy link mời' });
    }

    // 2. Nếu không có quyền -> 403
    if (!isOwner && !isSelf && !isAdmin) {
      return res.status(403).json({ error: 'Bạn không có quyền thực hiện thao tác này' });
    }

    // Chặn ký tự đặc biệt để không chèn được điều kiện vào bộ lọc .or() của PostgREST
    if (!/^[A-Za-z0-9-]+$/.test(String(targetUid))) {
      return res.status(400).json({ error: 'Mã thành viên không hợp lệ' });
    }

    // 3. DELETE FROM trip_collaborators WHERE trip_id = :id AND (user_id = :uid OR id = :uid)
    const { data: deletedRows, error: deleteError } = await supabaseAdmin
      .from('trip_collaborators')
      .delete()
      .eq('trip_id', tripId)
      .or(`user_id.eq.${targetUid},id.eq.${targetUid}`)
      .select('user_id');

    if (deleteError) throw deleteError;

    const removedUserId: string | null = (deletedRows && deletedRows[0]?.user_id) || null;
    const isSelfLeave = isSelf || removedUserId === currentUserId;

    if (deletedRows && deletedRows.length > 0) {
      // Auto-log activity + báo cho các thành viên
      await logActivity(tripId, currentUserId, 'leave_trip', null, null, isSelfLeave ? null : { removed_user_id: removedUserId });
      await broadcastMembersUpdated(tripId, isSelfLeave ? 'left' : 'removed', removedUserId || targetUid);
    }

    // 4. Return
    return res.json({ message: 'Đã xóa thành viên' });
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to remove collaborator', details: error.message });
  }
});

// POST /api/trips/:id/activity — Ghi log một hành động
router.post('/:id/activity', requireAuth, async (req: any, res: Response) => {
  try {
    const tripId = req.params.id;
    const userId = req.user.id;
    const { action_type, item_title, item_id, detail } = req.body;

    // Validate action_type
    const VALID_ACTIONS = ['drag_item','edit_item','add_item','delete_item','join_trip','leave_trip','save_schedule','apply_ai','view_trip'];
    if (!VALID_ACTIONS.includes(action_type)) {
      return res.status(400).json({ error: 'Invalid action_type' });
    }

    // Chỉ owner/collaborator/admin mới được ghi log (log được broadcast tới cả nhóm)
    const isAdmin = req.isAdmin === true || req.user?.role === 'admin';
    const access = await verifyTripAccess(tripId, userId, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.hasAccess) return res.status(403).json({ error: 'Bạn không có quyền ghi hoạt động cho chuyến đi này' });

    // Lấy display_name của user
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('full_name, email, avatar_url')
      .eq('id', userId)
      .maybeSingle();

    const displayName = profile?.full_name || profile?.email?.split('@')[0] || 'Thành viên';

    // Insert log
    const { data: log, error } = await supabaseAdmin
      .from('trip_activity_log')
      .insert({
        trip_id: tripId,
        user_id: userId,
        action_type,
        item_title: item_title || null,
        item_id: item_id || null,
        detail: detail || null,
      })
      .select()
      .single();

    if (error) throw error;

    const activityRow = {
      ...log,
      display_name: displayName,
      avatar_url: profile?.avatar_url || null,
    };
    // Server phát new_activity cho cả nhóm (client không cần tự relay)
    void broadcastRealtime(`trip:${tripId}`, 'new_activity', activityRow);

    return res.json(activityRow);
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to log activity', details: err.message });
  }
});

// GET /api/trips/:id/activity — Lấy lịch sử activity (50 log gần nhất)
router.get('/:id/activity', requireAuth, async (req: any, res: Response) => {
  try {
    const tripId = req.params.id;
    const limit = Math.min(Number(req.query.limit) || 50, 100);

    const isAdmin = req.isAdmin === true || req.user?.role === 'admin';
    const access = await verifyTripAccess(tripId, req.user!.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.hasAccess) return res.status(403).json({ error: 'Bạn không có quyền xem hoạt động của chuyến đi này' });

    const { data: logs, error } = await supabaseAdmin
      .from('trip_activity_log')
      .select('id, trip_id, user_id, action_type, item_title, item_id, detail, created_at')
      .eq('trip_id', tripId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;

    const userIds = [...new Set((logs || []).map((l: any) => l.user_id).filter(Boolean))];
    const profileMap: Record<string, any> = {};
    if (userIds.length > 0) {
      const { data: profiles } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, email, avatar_url')
        .in('id', userIds);
      (profiles || []).forEach((p: any) => {
        profileMap[p.id] = p;
      });
    }

    return res.json({
      logs: (logs || []).map(log => {
        const prof = profileMap[log.user_id];
        return {
          ...log,
          display_name: prof?.full_name || prof?.email?.split('@')[0] || 'Thành viên',
          avatar_url: prof?.avatar_url || null,
        };
      })
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to fetch activity', details: err.message });
  }
});

// GET /api/trips/:id - Get a specific trip detail with days and items
// ─── GET /trips/:id/public ── Public view (no auth required, for share links) ──
router.get('/:id/public', async (req, res: Response) => {
  const tripId = req.params.id;
  try {
    const { data: trip, error: tripError } = await supabaseAdmin
      .from('trips')
      .select('id,title,destination_city,start_date,end_date,budget_total,traveler_count,traveler_type,status,is_public')
      .eq('id', tripId)
      .eq('is_public', true)
      .single();

    if (tripError || !trip) {
      return res.status(404).json({ error: 'Chuyến đi không tồn tại hoặc đang ở chế độ riêng tư' });
    }

    const { data: days } = await supabaseAdmin
      .from('itinerary_days')
      .select('*')
      .eq('trip_id', tripId)
      .order('day_number', { ascending: true });

    let daysWithItems: any[] = [];
    if (days && days.length > 0) {
      const dayIds = days.map(d => d.id);
      const { data: items } = await supabaseAdmin
        .from('itinerary_items')
        .select('id,item_type,title,description,start_time,end_time,estimated_cost,location_lat,location_lng,google_place_id,status,order_index,day_id')
        .in('day_id', dayIds)
        .neq('status', 'replaced')
        .neq('status', 'skipped')
        .order('order_index', { ascending: true });

      daysWithItems = days.map(day => ({
        ...day,
        items: (items || []).filter(i => i.day_id === day.id),
      }));
    }

    return res.json({ ...trip, days: daysWithItems });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Helper: Lấy danh sách đối tác xác thực hợp lệ cho chuyến đi Pro
 * Tự kết hợp dữ liệu local đã xác minh thuộc thành phố của chuyến đi Pro.
 */
export async function getEligiblePartnersForTrip(trip: any): Promise<any[]> {
  const isTripPro = isTripProEntitled(trip);
  if (!isTripPro) return [];
  const city = trip?.destination_city || trip?.destination_province || '';
  if (!city) return [];
  const cityCoords = getCityCoordinates(city);
  const lat = (trip?.lat !== undefined && trip?.lat !== null && !isNaN(Number(trip?.lat))) ? Number(trip?.lat) : cityCoords.lat;
  const lng = (trip?.lng !== undefined && trip?.lng !== null && !isNaN(Number(trip?.lng))) ? Number(trip?.lng) : cityCoords.lng;
  return await getRelevantPartners(city, lat, lng, trip?.preferences || {});
}

/**
 * Helper: Chuẩn hóa và làm sạch thông tin đối tác cho từng địa điểm lịch trình
 * - Chuyến Pro & đối tác hợp lệ: làm giàu provenance và booking_url
 * - Chuyến Free hoặc đối tác không hợp lệ: làm sạch toàn bộ cờ/dữ liệu đối tác, bảo tồn dữ liệu địa điểm thường
 */
export function sanitizeItineraryItemForTrip(
  item: any,
  isTripPro: boolean,
  eligiblePartnerMap: Map<string, any>
): any {
  let rawPid: string | null = null;
  if (item.partner_id) {
    rawPid = String(item.partner_id).replace('partner_', '');
  } else if (item.google_place_id && typeof item.google_place_id === 'string' && item.google_place_id.startsWith('partner_')) {
    rawPid = item.google_place_id.replace('partner_', '');
  }

  const isEligiblePartner = Boolean(isTripPro && rawPid && eligiblePartnerMap.has(rawPid));

  if (isEligiblePartner) {
    const matchedPartner = eligiblePartnerMap.get(rawPid!)!;
    const authoritativeBookingUrl = matchedPartner.booking_url || null;
    let sanitizedI18n = item.i18n;
    if (sanitizedI18n && typeof sanitizedI18n === 'object') {
      sanitizedI18n = { ...sanitizedI18n };
      delete sanitizedI18n.pro_privilege;
      if (sanitizedI18n.booking_url !== undefined) {
        sanitizedI18n.booking_url = authoritativeBookingUrl;
      }
      sanitizedI18n.pro_badge = 'Dữ liệu Pro';
      sanitizedI18n.is_pro_partner = true;
    }
    return {
      ...item,
      partner_id: String(matchedPartner.id),
      google_place_id: item.google_place_id || `partner_${matchedPartner.id}`,
      is_partner: true,
      is_pro_partner: true,
      pro_badge: 'Dữ liệu Pro',
      source: 'admin_partner',
      booking_url: authoritativeBookingUrl,
      pro_privilege: null,
      i18n: sanitizedI18n
    };
  }

  const hasNestedPartnerProvenance = Boolean(
    item.i18n && typeof item.i18n === 'object' && (
      item.i18n.partner_id ||
      item.i18n.source === 'admin_partner' ||
      item.i18n.is_partner ||
      item.i18n.is_pro_partner ||
      item.i18n.pro_badge ||
      item.i18n.pro_privilege ||
      item.i18n.badge === 'Dữ liệu Pro'
    )
  );

  const hadPartnerProvenance = Boolean(
    rawPid ||
    item.source === 'admin_partner' ||
    item.is_pro_partner ||
    item.is_partner ||
    item.pro_badge ||
    item.pro_privilege ||
    item.badge === 'Dữ liệu Pro' ||
    (item.google_place_id && typeof item.google_place_id === 'string' && item.google_place_id.startsWith('partner_')) ||
    hasNestedPartnerProvenance
  );

  let sanitizedI18n = item.i18n;
  if (sanitizedI18n && typeof sanitizedI18n === 'object') {
    sanitizedI18n = { ...sanitizedI18n };
    delete sanitizedI18n.pro_badge;
    delete sanitizedI18n.partner_id;
    delete sanitizedI18n.is_partner;
    delete sanitizedI18n.is_pro_partner;
    delete sanitizedI18n.pro_privilege;
    if (sanitizedI18n.source === 'admin_partner') {
      delete sanitizedI18n.source;
    }
    if (sanitizedI18n.badge === 'Dữ liệu Pro' || (hadPartnerProvenance && sanitizedI18n.badge === 'Đối tác')) {
      delete sanitizedI18n.badge;
    }
    if (hadPartnerProvenance) {
      delete sanitizedI18n.booking_url;
    }
  }

  return {
    ...item,
    partner_id: null,
    google_place_id: (item.google_place_id && typeof item.google_place_id === 'string' && item.google_place_id.startsWith('partner_'))
      ? null
      : item.google_place_id,
    source: item.source === 'admin_partner' ? null : item.source,
    pro_badge: null,
    badge: (item.badge === 'Dữ liệu Pro' || (hadPartnerProvenance && item.badge === 'Đối tác')) ? null : item.badge,
    is_partner: false,
    is_pro_partner: false,
    pro_privilege: null,
    booking_url: hadPartnerProvenance ? null : (item.booking_url || null),
    i18n: sanitizedI18n
  };
}

router.get('/:id', requireAuth, async (req: any, res: Response) => {
  const tripId = req.params.id;

  try {
    const [tripResult, collaboratorsResult] = await Promise.all([
      supabaseAdmin
        .from('trips')
        .select('*')
        .eq('id', tripId)
        .single(),
      supabaseAdmin
        .from('trip_collaborators')
        .select('id, user_id, role, invited_by, created_at')
        .eq('trip_id', tripId)
    ]);

    const { data: trip, error: tripError } = tripResult;
    const { data: collaborators } = collaboratorsResult;

    if (tripError || !trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    // Check authorization: owner, public, collaborator, or admin
    const isOwner = trip.user_id === req.user!.id;
    const isPublic = !!trip.is_public;
    const isAdmin = req.isAdmin === true || req.user?.role === 'admin';
    const isCollaborator = (collaborators || []).some(
      (c: any) => c.user_id === req.user!.id
    );
    if (!isOwner && !isPublic && !isAdmin && !isCollaborator) {
      return res.status(403).json({ error: 'Bạn không có quyền truy cập chuyến đi này' });
    }

    const isTripPro = isTripProEntitled(trip);

    // Gom các query không phụ thuộc nhau vào Promise.all:
    // Đối với chuyến Pro: lấy danh sách đối tác xác thực hợp lệ qua getEligiblePartnersForTrip
    // Đối với chuyến Free: không query đối tác
    const eligiblePartnersPromise = isTripPro
      ? getEligiblePartnersForTrip(trip)
      : Promise.resolve([]);

    const [
      daysResult,
      eligiblePartners,
      revisionsResult,
      priorTripsResult
    ] = await Promise.all([
      supabaseAdmin
        .from('itinerary_days')
        .select('*')
        .eq('trip_id', tripId)
        .order('day_number', { ascending: true }),
      eligiblePartnersPromise,
      supabaseAdmin
        .from('itinerary_revisions')
        .select('*')
        .eq('trip_id', tripId)
        .order('created_at', { ascending: false })
        .limit(10),
      supabaseAdmin
        .from('trips')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', trip.user_id)
        .lte('created_at', trip.created_at)
    ]);

    if (daysResult.error) throw daysResult.error;

    const days = daysResult.data || [];
    const revisions = revisionsResult.data || [];
    const priorTripsCount = priorTripsResult.count ?? 0;

    let daysWithItems: any[] = [];
    if (days.length > 0) {
      const dayIds = days.map((d: any) => d.id);
      const { data: items, error: itemsError } = await supabaseAdmin
        .from('itinerary_items')
        .select('*')
        .in('day_id', dayIds)
        .order('order_index', { ascending: true });

      if (itemsError) throw itemsError;

      // Xây dựng partnerMap từ các đối tác xác thực hợp lệ
      const partnerMap = new Map((eligiblePartners || []).map((p: any) => [String(p.id), p]));

      // Làm giàu thông tin đối tác cho chuyến Pro, hoặc làm sạch triệt để provenance đối tác cho chuyến Free / noneligible
      const enrichedItems = (items || []).map((item: any) =>
        sanitizeItineraryItemForTrip(item, isTripPro, partnerMap)
      );

      daysWithItems = days.map((day: any) => ({
        ...day,
        items: enrichedItems.filter((item: any) => item.day_id === day.id)
      }));
    }

    const isFreeTier = priorTripsCount <= 3;

    // Lấy profile thành viên (trước đây đọc c.profiles nhưng không hề join nên luôn undefined)
    const collabUserIds = (collaborators || []).map((c: any) => c.user_id).filter(Boolean);
    const collabProfileMap = new Map<string, any>();
    if (collabUserIds.length > 0) {
      const { data: collabProfiles } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, avatar_url, is_premium')
        .in('id', collabUserIds);
      (collabProfiles || []).forEach((p: any) => collabProfileMap.set(p.id, p));
    }

    // Người xem công khai (không phải owner/admin/thành viên) không được thấy token mời
    const responsePrefs = (!isOwner && !isAdmin && !isCollaborator && trip.preferences && typeof trip.preferences === 'object' && !Array.isArray(trip.preferences))
      ? (({ pending_invites: _pi, invite_token: _it, ...rest }: any) => rest)(trip.preferences)
      : trip.preferences;

    return res.json({
      ...trip,
      preferences: trip.status === TripStatus.DRAFT && Array.isArray(responsePrefs?.pregen_places)
        ? { ...responsePrefs, pregen_places: filterSavedPlaceSuggestions(trip.destination_city || '', responsePrefs.pregen_places) }
        : responsePrefs,
      is_ai_pro: isTripPro,
      days: daysWithItems,
      revisions: revisions || [],
      is_free_tier: isFreeTier,
      collaborators: (collaborators || []).map((c: any) => ({
        id: c.id,
        user_id: c.user_id,
        role: c.role,
        accepted_at: c.created_at,
        display_name: collabProfileMap.get(c.user_id)?.full_name || 'Thành viên',
        avatar_url: collabProfileMap.get(c.user_id)?.avatar_url || null,
        is_premium: collabProfileMap.get(c.user_id)?.is_premium,
      })),
      is_shared: (collaborators || []).length > 0,
      member_count: (collaborators || []).length + 1, // +1 cho owner
    });
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to retrieve trip details', details: error.message });
  }
});

// POST /api/trips/pregen-places - AI sinh động danh sách địa điểm phong phú kèm tọa độ chuẩn theo ngân sách và sở thích
router.post('/pregen-places', requireAuth, async (req: any, res: Response) => {
  try {
    const {
      destination_city,
      days_count,
      budget_total,
      budget_breakdown,
      preferences,
      traveler_type,
      traveler_count,
      special_requirements,
      ai_provider,
      mode,
      cart_items,
      is_cart_mode,
      num_places
    } = req.body;

    if (typeof destination_city !== 'string' || !destination_city.trim()) {
      return res.status(400).json({ error: 'Thiếu thông tin thành phố điểm đến' });
    }

    const userId = req.user?.id;
    const requestsPro = req.body.is_ai_pro === true || req.body.use_pro_workspace === true || preferences?.is_ai_pro === true || preferences?.ai_tier === 'pro' || preferences?.use_pro_workspace === true || ai_provider === 'custom_openai';
    let hasProAccess = Boolean(req.isAdmin);
    if (requestsPro && req.body.trip_id) {
      const access = await verifyTripAccess(String(req.body.trip_id), userId, Boolean(req.isAdmin));
      if (!access.trip) return res.status(404).json({ error: 'Không tìm thấy chuyến đi.' });
      if (!access.hasAccess) return res.status(403).json({ error: 'Bạn không có quyền truy cập chuyến đi này.' });
      if (normalizeCityName(destination_city) !== normalizeCityName(access.trip.destination_city || access.trip.destination_province || '')) return res.status(400).json({ error: 'Điểm đến phải khớp với chuyến đi đã lưu.' });
      hasProAccess = hasProAccess || isTripProEntitled(access.trip);
    }
    if (!hasProAccess && userId) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();
      hasProAccess = isUserPremium(profile) || (requestsPro && Boolean(await getAnnualProUntil(userId)));
    }
    if (requestsPro && !hasProAccess) return res.status(403).json({ error: 'Bạn cần lượt Pro để nạp dữ liệu địa phương cho AI Pro.', requires_premium: true });
    const isPro = requestsPro && hasProAccess;

    const isCart = Boolean(mode === 'cart' || (cart_items && Array.isArray(cart_items) && cart_items.length > 0) || is_cart_mode === true);
    const phanThietScope = getPhanThietPoolScope(destination_city);
    const cityCoords = phanThietScope?.center ?? getCityCoordinates(destination_city);

    let partnerRichPlaces: any[] = [];
    if (isPro) {
      const relevantPartners = await getRelevantPartners(
        phanThietScope ? 'Phan Thiết' : destination_city,
        cityCoords.lat,
        cityCoords.lng,
        preferences || {},
        Number(budget_total) || 5000000,
        '',
        '',
        Number(traveler_count) || 1
      );

      partnerRichPlaces = relevantPartners.map((p, idx) => {
        let cat: 'dining' | 'cafe' | 'hotel' | 'attraction' | 'experience' = 'attraction';
        if (p.category === 'cafe') cat = 'cafe';
        else if (['restaurant', 'food', 'dining'].includes(p.category)) cat = 'dining';
        else if (['hotel', 'homestay', 'resort', 'accommodation'].includes(p.category)) cat = 'hotel';
        else if (p.category === 'attraction') cat = 'attraction';
        else cat = 'experience';

        const referencePrice = p.i18n?.original_price;
        const priceMatch = typeof referencePrice === 'string'
          ? referencePrice.trim().match(/^(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:đ|₫|vnd|vnđ)?$/i)
          : null;
        const exactPrice = typeof referencePrice === 'number' ? referencePrice
          : priceMatch ? Number(priceMatch[1].replace(/[.,]/g, ''))
          : typeof referencePrice === 'string' && /^miễn phí$/i.test(referencePrice.trim()) ? 0 : null;

        return {
          id: `partner_${p.id}`,
          partner_id: p.id,
          name: p.name,
          category: cat,
          suggested_day: (idx % (Number(days_count) || 2)) + 1,
          lat: p.lat,
          lng: p.lng,
          address: p.address,
          estimated_cost: exactPrice,
          original_price: referencePrice,
          i18n: p.i18n,
          rating: p.admin_rating || 4.8,
          time_slot_suggestion: '09:00 - 11:00',
          description: p.description || p.address,
          social_review_quote: p.social_review_quote || '',
          opening_hours: p.opening_hours || p.i18n?.opening_hours || '',
          avg_duration_minutes: p.avg_duration_minutes || p.i18n?.avg_duration_minutes || 60,
          booking_url: p.booking_url || p.website_url || '',
          is_partner: true,
          pro_badge: 'Dữ liệu Pro',
          source: 'admin_partner',
          why_recommended: 'Địa điểm đối tác xác thực'
        };
      });
    }

    const pool = await generateRichPlacesPool({
      destination_city,
      days_count: Number(days_count) || 2,
      budget_total: Number(budget_total) || 5000000,
      traveler_count: Number(traveler_count) || 1,
      budget_breakdown,
      preferences: Array.isArray(preferences) ? preferences : (preferences ? [preferences] : []),
      traveler_type,
      special_requirements,
      ai_provider: isPro ? ai_provider : undefined,
      is_cart_mode: isCart,
      num_places: Number(num_places) || (isCart ? 25 : 20),
      is_ai_pro: isPro,
      partner_places: partnerRichPlaces
    });

    return res.json({
      success: true,
      places: pool.places,
      city_center: pool.city_center
    });
  } catch (error: any) {
    console.error('[pregen-places error]:', error.message);
    const destCity = req.body?.destination_city || 'Hồ Chí Minh';
    const cityCoords = getPhanThietPoolScope(destCity)?.center ?? getCityCoordinates(destCity);
    const fallbackPlaces = buildRichPlacesFallback(
      destCity,
      Number(req.body?.days_count) || 2,
      false,
      cityCoords
    );

    return res.json({
      success: true,
      places: fallbackPlaces,
      city_center: cityCoords
    });
  }
});

// POST /api/trips - Create a new trip and generate AI itinerary
router.post('/', requireAuth, aiGenerationLimiter, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  
  const {
    draft_id,
    draftId,
    title,
    destination_city,
    start_date,
    end_date,
    budget_total: rawBudgetTotal,
    budget_breakdown,
    traveler_count,
    traveler_type,
    preferences,
    health_conditions,
    special_requirements,
    cart_items,
    creation_mode,
    is_draft,
    is_finalizing
  } = req.body;

  // Check trip creation quota: Free = 3 trips, custom_quota for purchased packs, Admin = unlimited
  const userId = req.user!.id;

  // Xác định rõ bản nháp đang chọn giỏ / mời nhóm (chưa chốt chuyến đi)
  const isFinalizing = Boolean(is_finalizing === true || is_finalizing === 'true');
  const isDraft = Boolean(is_draft === true || is_draft === 'true');
  const isDraftOnly = Boolean(isDraft || (creation_mode === 'manual' && !isFinalizing));

  // Kiểm tra nếu có draft_id: kiểm tra trong DB xem có trip với id === draft_id không
  const targetDraftId = draft_id || draftId;
  let existingDraftTrip: any = null;
  if (targetDraftId) {
    const { data: foundDraftTrip, error: findTripErr } = await supabaseAdmin
      .from('trips')
      .select('*')
      .eq('id', targetDraftId)
      .maybeSingle();

    if (!findTripErr && foundDraftTrip) {
      if (foundDraftTrip.user_id !== userId) {
        return res.status(403).json({
          error: 'Chỉ trưởng nhóm (người khởi tạo) mới có quyền chốt danh sách và tạo lịch trình chuyến đi!'
        });
      }
      if (foundDraftTrip.status && foundDraftTrip.status !== TripStatus.DRAFT) {
        return isFinalizing
          ? res.status(200).json(foundDraftTrip)
          : res.status(409).json({ error: 'Chuyến đi này đã được tạo.' });
      }
      existingDraftTrip = foundDraftTrip;
    }
  }

  const categoryBudget = asObject(budget_breakdown);
  const budgetCategories = ['transport', 'accommodation', 'dining', 'cafe', 'entertainment'];
  const enteredBudget = Object.fromEntries(budgetCategories.flatMap((key) => {
    const amount = categoryBudget[key];
    return typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0 ? [[key, amount]] : [];
  }));
  const categoryTotal = Object.values(enteredBudget).reduce((sum, amount) => sum + amount, 0);
  const budget_total = rawBudgetTotal ?? categoryTotal;
  if (rawBudgetTotal != null && (!Number.isFinite(Number(rawBudgetTotal)) || categoryTotal > Number(rawBudgetTotal))) {
    return res.status(400).json({ error: 'Tổng ngân sách phải đủ cho các khoản đã phân bổ.' });
  }
  const budgetPatch = Object.keys(enteredBudget).length > 0
    ? { budget_breakdown: { ...asObject(existingDraftTrip?.budget_breakdown), ...enteredBudget } }
    : {};

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  const isAdmin = req.isAdmin === true || profile?.role === UserRole.ADMIN;

  // Admin chỉ quản lý nghiệp vụ hệ thống, không tạo chuyến đi cá nhân
  if (isAdmin) {
    return res.status(403).json({
      error: 'Tài khoản Quản trị viên chỉ quản lý nghiệp vụ hệ thống và không tạo chuyến đi cá nhân. Vui lòng đăng nhập tài khoản Người dùng để tạo lịch trình.'
    });
  }

  // Pro là OPT-IN: người dùng chủ động chọn tạo chuyến Pro hoặc dùng tính năng Pro
  // Tuyệt đối KHÔNG tự động ép chuyến đi thành Pro chỉ vì user đang có gói Pro
  const wantsPro = Boolean(
    req.body.is_ai_pro === true ||
    req.body.use_pro_workspace === true ||
    (creation_mode === 'manual' && req.body.use_pro_workspace === true) ||
    preferences?.is_ai_pro === true ||
    preferences?.use_pro_workspace === true ||
    existingDraftTrip?.preferences?.is_ai_pro === true ||
    existingDraftTrip?.preferences?.ai_tier === 'pro'
  );

  if (!wantsPro) {
    return res.status(403).json({ error: 'Chuyến đi mới cần quyền Pro và được lập từ Live Map.', requires_premium: true });
  }
  const proInfo = getProCredits(profile, new Date());
  const hasProAccess = proInfo.total > 0 || Boolean(await getAnnualProUntil(userId));
  const alreadyConsumed = Boolean(existingDraftTrip?.preferences?.pro_credit_consumed);

  if (!alreadyConsumed && !hasProAccess) {
    return res.status(403).json({
      error: 'Bạn đã hết lượt Pro. Chọn gói Pro để tiếp tục lập chuyến.',
      requires_premium: true
    });
  }

  if (isDraftOnly && creation_mode !== 'manual') {
    return res.status(400).json({ error: 'Chỉ có thể tạo bản nháp từ Live Map.' });
  }
  const selectedCart = Array.isArray(cart_items) ? cart_items : [];
  const invalidPlace = selectedCart.some((item) => {
    const name = item?.place?.name ?? item?.place?.title ?? item?.name ?? item?.title;
    return typeof name !== 'string' || !name.trim();
  });
  if (invalidPlace || (!isDraftOnly && !selectedCart.length)) {
    return res.status(400).json({ error: 'Hãy chọn ít nhất một địa điểm trên Live Map trước khi xếp lịch.' });
  }

  const isAiPro = wantsPro && (alreadyConsumed || hasProAccess || Boolean(profile?.role === 'admin'));

  if (!destination_city || !start_date || !end_date || !budget_total) {
    return res.status(400).json({ error: 'Missing required parameters: destination_city, start_date, end_date, budget_total' });
  }

  // Auto-correct year if the date is too far in the past (> 30 days ago)
  // This handles cases where the AI chatbot inferred the wrong year
  const autoCorrectDate = (dateStr: string): string => {
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return dateStr;
    const nowUtc = new Date();
    const vietnamNow = new Date(nowUtc.getTime() + 7 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(vietnamNow.getTime() - 30 * 24 * 60 * 60 * 1000);
    if (date < thirtyDaysAgo) {
      date.setFullYear(date.getFullYear() + 1);
      return date.toISOString().split('T')[0];
    }
    return dateStr;
  };

  const correctedStartDate = autoCorrectDate(start_date);
  const correctedEndDate = autoCorrectDate(end_date);

  if (new Date(correctedStartDate) > new Date(correctedEndDate)) {
    return res.status(400).json({
      error: `Ngày bắt đầu (${correctedStartDate}) phải trước ngày kết thúc (${correctedEndDate}). Vui lòng kiểm tra lại ngày du lịch.`
    });
  }

  // Predict realistic minimum cost for trip validation
  const start = new Date(correctedStartDate);
  const end = new Date(correctedEndDate);
  let daysCount = 1;
  if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
    const diffTime = Math.abs(end.getTime() - start.getTime());
    daysCount = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
  }
  const nightsCount = Math.max(0, daysCount - 1);
  const travelers = Math.max(1, parseInt(traveler_count || '1'));
  
  const parsedBudget = Number(budget_total);
  if (!Number.isSafeInteger(parsedBudget) || parsedBudget <= 0) {
    return res.status(400).json({ error: 'Vui lòng nhập tổng ngân sách lớn hơn 0.' });
  }

  let createdTripId: string | null = null;
  let quotaDeducted = false;

  try {
    // 1. Resolve coordinates
    const { lat, lng } = getCityCoordinates(destination_city);

    // Xử lý chế độ tạo thủ công: creation_mode === 'manual'
    if (creation_mode === 'manual') {
      let manualPartners: any[] = [];
      if (isAiPro) {
        manualPartners = await getRelevantPartners(
          destination_city,
          lat,
          lng,
          preferences || {},
          parseFloat(budget_total) || 0,
          correctedStartDate,
          correctedEndDate,
          parseInt(traveler_count || '1')
        );
      }
      const validPartnerIds = new Set(manualPartners.map(p => p.id));
      const keepUnscheduledPlaces = !isDraftOnly && req.body.keep_unscheduled_places === true;
      const pregenPlaces = req.body.pregen_places || preferences?.pregen_places || existingDraftTrip?.preferences?.pregen_places || [];
      const workspaceStage = req.body.workspace_stage || preferences?.workspace_stage || existingDraftTrip?.preferences?.workspace_stage || 'draft_pool';
      // Mã tham gia: tái dùng mã VIVU còn hạn của bản nháp, nếu không có thì sinh mã mới (không trùng)
      const existingDraftPrefs = asObject(existingDraftTrip?.preferences);
      const manualInviteSeed = seedTripInvites(existingDraftPrefs, req.user!.id, pickActiveInviteCode(existingDraftPrefs) || await generateUniqueInviteCode());

      const enrichedPreferences = {
        ...existingDraftPrefs,
        ...(preferences || {}),
        invite_code: manualInviteSeed.invite_code,
        pending_invites: manualInviteSeed.pending_invites,
        pregen_places: pregenPlaces,
        workspace_stage: workspaceStage,
        is_ai_pro: isAiPro,
        use_local_data: isAiPro,
        ai_tier: isAiPro ? 'pro' : 'standard',
        use_pro_workspace: Boolean(req.body.use_pro_workspace || preferences?.use_pro_workspace),
        creation_mode: 'manual',
        ...(keepUnscheduledPlaces ? { standby_places: [] as Record<string, unknown>[] } : {}),
        pro_credit_consumed: Boolean(existingDraftTrip?.preferences?.pro_credit_consumed),
        quota_consumed: Boolean(existingDraftTrip?.preferences?.quota_consumed)
      };

      let trip: any;
      if (existingDraftTrip) {
        // Tái sử dụng chính bản ghi draft_id: Update thông tin mới, giữ nguyên trip_collaborators 100%
        const { data: updatedTrip, error: updateErr } = await supabaseAdmin
          .from('trips')
          .update({
            title: title || `Chuyến đi ${destination_city}`,
            destination_city,
            destination_province: destination_city,
            start_date: correctedStartDate,
            end_date: correctedEndDate,
            budget_total: parseFloat(budget_total),
            ...budgetPatch,
            traveler_count: parseInt(traveler_count || '1'),
            traveler_type: traveler_type || TravelerType.SOLO,
            preferences: enrichedPreferences,
            health_conditions: health_conditions || '',
            special_requirements: special_requirements || '',
            status: TripStatus.DRAFT
          })
          .eq('id', existingDraftTrip.id)
          .select()
          .single();

        if (updateErr || !updatedTrip) {
          throw updateErr || new Error('Failed to update draft trip record in manual mode');
        }
        trip = updatedTrip;
        createdTripId = existingDraftTrip.id;

        // Xóa các items và ngày itinerary_days cũ của draft_id (nếu có) để chuẩn bị tạo các ngày mới theo lịch trình vừa chốt
        const { data: oldDays } = await supabaseAdmin
          .from('itinerary_days')
          .select('id')
          .eq('trip_id', existingDraftTrip.id);
        if (oldDays && oldDays.length > 0) {
          const oldDayIds = oldDays.map(d => d.id);
          await supabaseAdmin
            .from('itinerary_items')
            .delete()
            .in('day_id', oldDayIds);
        }
        const { error: delDaysErr } = await supabaseAdmin
          .from('itinerary_days')
          .delete()
          .eq('trip_id', existingDraftTrip.id);

        if (delDaysErr) {
          console.error('[CreateTripManual] Failed to delete old itinerary_days:', delDaysErr.message);
        }
      } else {
        // 1. Tạo bản ghi trips với status: TripStatus.DRAFT, preferences enriched
        const { data: newTrip, error: tripError } = await supabaseAdmin
          .from('trips')
          .insert({
            user_id: req.user!.id,
            title: title || `Chuyến đi ${destination_city}`,
            destination_city,
            destination_province: destination_city,
            start_date: correctedStartDate,
            end_date: correctedEndDate,
            budget_total: parseFloat(budget_total),
            ...budgetPatch,
            traveler_count: parseInt(traveler_count || '1'),
            traveler_type: traveler_type || TravelerType.SOLO,
            preferences: enrichedPreferences,
            health_conditions: health_conditions || '',
            special_requirements: special_requirements || '',
            status: TripStatus.DRAFT
          })
          .select()
          .single();

        if (tripError || !newTrip) {
          throw tripError || new Error('Failed to create trip record in manual mode');
        }
        trip = newTrip;
        createdTripId = trip.id;
      }

      // Liên kết toàn bộ tin nhắn chat chung cũ (với trip_id IS NULL) sang chuyến đi mới này
      const { error: chatLinkErr } = await supabaseAdmin
        .from('trip_chat_messages')
        .update({ trip_id: trip.id })
        .eq('user_id', req.user!.id)
        .is('trip_id', null);

      if (chatLinkErr) {
        console.error('[CreateTripManual] Failed to associate chat history with new trip:', chatLinkErr.message);
      }

      // 2. Sinh các ngày itinerary_days từ start_date đến end_date
      const manualDaysToInsert: any[] = [];
      const currDate = new Date(correctedStartDate);
      const lastDate = new Date(correctedEndDate);
      let dayIdx = 1;
      while (currDate <= lastDate) {
        manualDaysToInsert.push({
          id: crypto.randomUUID(),
          trip_id: trip.id,
          day_number: dayIdx,
          date: currDate.toISOString().split('T')[0],
          weather_summary: { note: 'Lịch trình tự chọn' }
        });
        currDate.setDate(currDate.getDate() + 1);
        dayIdx++;
      }

      // Fallback nếu có lỗi vòng lặp ngày
      if (manualDaysToInsert.length === 0) {
        manualDaysToInsert.push({
          id: crypto.randomUUID(),
          trip_id: trip.id,
          day_number: 1,
          date: correctedStartDate,
          weather_summary: { note: 'Lịch trình tự chọn' }
        });
      }

      const daysResult = await supabaseAdmin.from('itinerary_days').insert(manualDaysToInsert);
      if (daysResult.error) throw daysResult.error;

      const firstDay = manualDaysToInsert[0];

      // 3. Đưa các cart_items vào từng ngày theo cấu hình của người dùng
      // Phân bổ khung giờ thông minh khoa học theo loại dịch vụ
      const safeCartItems: any[] = Array.isArray(cart_items) ? cart_items : [];
      const manualItemsToInsert: any[] = [];

      const computeSmartTimeSlot = (category: string, orderInDay: number) => {
        if (category === 'accommodation') {
          return { start: '14:00:00', end: '15:00:00' };
        }
        const timeline = [
          { start: '07:30:00', end: '08:45:00' },
          { start: '09:00:00', end: '10:30:00' },
          { start: '10:45:00', end: '12:00:00' },
          { start: '12:15:00', end: '13:30:00' },
          { start: '15:30:00', end: '17:30:00' },
          { start: '18:30:00', end: '20:00:00' },
          { start: '20:15:00', end: '22:00:00' },
        ];
        return timeline[orderInDay % timeline.length];
      };

      safeCartItems.forEach((cItem) => {
        const place = cItem.place || cItem;
        const rawCost = cItem.custom_cost !== undefined ? cItem.custom_cost : place.estimated_cost;
        const estimatedCost = parseOptionalCost(rawCost, false);

        const rawCategory = String(place.category || '').toLowerCase();
        let normalizedType: 'accommodation' | 'transport' | 'dining' | 'attraction' | 'rental' | 'experience' = 'attraction';
        if (['accommodation', 'transport', 'dining', 'attraction', 'rental', 'experience'].includes(rawCategory)) {
          normalizedType = rawCategory as any;
        } else if (rawCategory === 'food' || rawCategory === 'restaurant' || rawCategory === 'cafe') {
          normalizedType = 'dining';
        } else if (rawCategory === 'hotel' || rawCategory === 'homestay' || rawCategory === 'resort') {
          normalizedType = 'accommodation';
        } else if (rawCategory === 'rental' || rawCategory === 'transport') {
          normalizedType = 'rental';
        }

        const rawPlaceId = place.id || place.google_place_id || cItem.partner_id || null;
        let itemPartnerId: string | null = null;
        if (isAiPro && rawPlaceId) {
          const cleanId = String(rawPlaceId).replace('partner_', '');
          const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
          if (uuidRegex.test(cleanId) && validPartnerIds.has(cleanId)) {
            itemPartnerId = cleanId;
          }
        }

        const hasManualSchedule = Boolean(cItem.start_time && Number(cItem.day_number) > 0);
        if (keepUnscheduledPlaces && !hasManualSchedule) {
          const name = place.name || place.title || cItem.title;
          enrichedPreferences.standby_places.push({
            id: rawPlaceId ? String(rawPlaceId) : crypto.randomUUID(),
            name,
            category: normalizedType,
            address: place.address || place.description || cItem.notes || '',
            lat: Number(place.lat) || lat,
            lng: Number(place.lng) || lng,
            cost: estimatedCost,
            suggestedDuration: Number(cItem.durationMinutes) || 90,
            ...(itemPartnerId && { partner_id: itemPartnerId, is_partner: true, is_pro_partner: true }),
          });
          return;
        }
        let matchedDay: any;
        let finalStartTime: string | null = null;
        let finalEndTime: string | null = null;

        if (hasManualSchedule) {
          const targetDayNum = Number(cItem.day_number);
          matchedDay = manualDaysToInsert.find(d => d.day_number === targetDayNum) || manualDaysToInsert[manualDaysToInsert.length - 1] || firstDay;
          finalStartTime = formatTimeForDb(cItem.start_time) || cItem.start_time;
          if (cItem.end_time) {
            finalEndTime = formatTimeForDb(cItem.end_time) || cItem.end_time;
          } else {
            const parts = String(cItem.start_time).split(/[-–—]/);
            if (parts.length > 1) {
              finalEndTime = formatTimeForDb(parts[1]) || null;
            } else if (finalStartTime) {
              const [h, m] = finalStartTime.split(':').map(Number);
              const endH = Math.min(23, (h || 0) + 1);
              finalEndTime = `${String(endH).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}:00`;
            }
          }
        } else {
          const targetDayNum = Number(cItem.day_number || cItem.target_day || place.suggested_day) || 1;
          matchedDay = manualDaysToInsert.find(d => d.day_number === targetDayNum) || firstDay;
          const currentCountInDay = manualItemsToInsert.filter(it => it.day_id === matchedDay.id).length;
          const dayTimeSlot = computeSmartTimeSlot(normalizedType, currentCountInDay);
          finalStartTime = dayTimeSlot.start;
          finalEndTime = dayTimeSlot.end;
        }

        const placeTitle = place.name || place.title || cItem.title || 'Địa điểm đã chọn';
        const finalLat = Number(place.lat) || lat;
        const finalLng = Number(place.lng) || lng;
        const finalAddress = place.address || place.description || cItem.notes || '';
        const currentCountInDay = manualItemsToInsert.filter(it => it.day_id === matchedDay.id).length;

        let manualDescription = finalAddress;
        let manualI18n: Record<string, any> = { ...(place.i18n || {}) };
        if (itemPartnerId) {
          manualI18n = {
            ...manualI18n,
            is_pro_partner: true,
            pro_badge: 'Dữ liệu Pro'
          };
          delete manualI18n.pro_privilege;
        } else {
          delete manualI18n.is_pro_partner;
          delete manualI18n.pro_badge;
          delete manualI18n.pro_privilege;
        }

        manualItemsToInsert.push({
          day_id: matchedDay.id,
          partner_id: itemPartnerId,
          item_type: normalizedType,
          title: placeTitle,
          description: manualDescription,
          start_time: finalStartTime,
          end_time: finalEndTime,
          location_name: placeTitle,
          location_lat: finalLat,
          location_lng: finalLng,
          google_place_id: rawPlaceId ? String(rawPlaceId) : null,
          estimated_cost: estimatedCost,
          booking_url: place.booking_url || place.google_map_url || null,
          order_index: cItem.order_index !== undefined ? Number(cItem.order_index) : (currentCountInDay + 1),
          status: 'planned',
          i18n: manualI18n
        });
      });

      if (manualItemsToInsert.length > 0) {
        const itemsResult = await supabaseAdmin.from('itinerary_items').insert(manualItemsToInsert);
        if (itemsResult.error) throw itemsResult.error;
      }

      // 4. Ghi vào bảng trip_cart_items để lưu vết
      if (safeCartItems.length > 0) {
        if (existingDraftTrip) {
          await supabaseAdmin.from('trip_cart_items').delete().eq('trip_id', trip.id);
        }
        const cartPayload = safeCartItems.map((cItem: any) => {
          const place = cItem.place || cItem;
        const rawPlaceId = cItem.partner_id || place.partner_id || place.google_place_id || place.id || null;
          let partnerId: string | null = null;
          if (isAiPro && rawPlaceId) {
            const cleanId = String(rawPlaceId).replace('partner_', '');
            const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
            if (uuidRegex.test(cleanId) && validPartnerIds.has(cleanId)) {
              partnerId = cleanId;
            }
          }

          return {
            trip_id: trip.id,
            partner_id: partnerId,
            custom_cost: cItem.custom_cost === null ? null : parseOptionalCost(cItem.custom_cost ?? place.estimated_cost, false),
            pricing_option: cItem.pricing_option === 'manual' ? 'manual' : 'auto',
            notes: place.name || cItem.notes || place.address || '',
          };
        });

        const { error: cartInsertErr } = await supabaseAdmin
          .from('trip_cart_items')
          .insert(cartPayload);
        if (cartInsertErr) {
          console.error('[CreateTripManual] Failed to save trip_cart_items:', cartInsertErr.message);
        }
      }

      // 5. Cập nhật quota chuyến đi (Pro hoặc Free): CHỈ trừ khi KHÔNG phải bản nháp đang chọn giỏ/mời nhóm (!isDraftOnly)
      if (!isDraftOnly) {
        // Lưu giỏ chờ trước khi RPC trừ lượt cập nhật preferences của chuyến.
        if (keepUnscheduledPlaces) {
          const { error: standbyError } = await supabaseAdmin.from('trips')
            .update({ preferences: enrichedPreferences }).eq('id', trip.id);
          if (standbyError) throw standbyError;
        }
        const deductResult = await deductTripQuota(userId, isAiPro, existingDraftTrip, trip.id, profile);
        if (!deductResult.success) {
          if (!existingDraftTrip && deductResult.safeToDelete) {
            await supabaseAdmin.from('trips').delete().eq('id', trip.id);
          }
          return res.status(deductResult.status || 403).json({
            error: typeof deductResult.error === 'string' ? deductResult.error : ((deductResult.error as any)?.message || 'Lỗi cập nhật hạn mức chuyến đi'),
            code: deductResult.code,
            requires_premium: deductResult.status === 403 && isAiPro
          });
        }
        if (deductResult.deducted) {
          quotaDeducted = true;
        }
      }

      if (!isDraftOnly) {
        const { error: finalizeError } = await supabaseAdmin.from('trips')
          .update({ status: TripStatus.ACTIVE }).eq('id', trip.id).eq('status', TripStatus.DRAFT);
        if (finalizeError) throw finalizeError;
      }

      // 6. Trả về status 201 với dữ liệu trip và days kèm items đã tạo, KHÔNG gọi AI generateItinerary
      const { data: fullTrip } = await supabaseAdmin
        .from('trips')
        .select('*')
        .eq('id', trip.id)
        .single();

      const dbDaysWithItems = manualDaysToInsert
        .sort((a, b) => a.day_number - b.day_number)
        .map(day => ({
          ...day,
          items: manualItemsToInsert.filter(item => item.day_id === day.id)
        }));

      return res.status(201).json(buildCreatedTripResponse(trip, fullTrip, enrichedPreferences, dbDaysWithItems, isAiPro, quotaDeducted));
    }

    const [weatherForecast, relevantPartners] = await Promise.all([
      getWeatherForecast(lat, lng, correctedStartDate, correctedEndDate).catch(() => []),
      getRelevantPartners(destination_city, lat, lng, preferences || {},
        parseFloat(budget_total) || 0, correctedStartDate, correctedEndDate, travelers).catch(() => []),
    ]);

    // Chuyển đổi cart_items thành PlaceCandidate nếu có
    const safeCartItems: any[] = Array.isArray(cart_items) ? cart_items : [];
    const cartPlaceCandidates: CartCandidate[] = safeCartItems.map((cItem: any) => {
      const p = cItem.place || cItem;
      const rawPlaceId = p.id || p.google_place_id || cItem.partner_id || `cart_${crypto.randomUUID()}`;
      const rawCategory = String(p.category || '').toLowerCase();
      let candidateCategory: 'accommodation' | 'dining' | 'attraction' | 'rental' = 'attraction';
      if (['hotel', 'homestay', 'resort', 'accommodation'].includes(rawCategory)) {
        candidateCategory = 'accommodation';
      } else if (['restaurant', 'cafe', 'food', 'dining'].includes(rawCategory)) {
        candidateCategory = 'dining';
      } else if (['transport', 'rental'].includes(rawCategory)) {
        candidateCategory = 'rental';
      }

      const rating = Number(p.rating) || Number(p.admin_rating) || 4.8;
      const priceLevel = Number(p.price_level) || 2;

      return {
        google_place_id: String(rawPlaceId),
        name: p.name || p.title || cItem.title || 'Địa điểm đã chọn',
        category: candidateCategory,
        lat: Number(p.lat) || lat,
        lng: Number(p.lng) || lng,
        rating,
        price_level: priceLevel,
        address: p.address || p.description || cItem.notes || '',
        booking_url: p.booking_url || p.google_map_url || undefined,
        estimatedCost: parseOptionalCost(cItem.custom_cost !== undefined ? cItem.custom_cost : p.estimated_cost, false),
        duration: Math.min(1440, Math.max(1, Math.floor(Number(cItem.durationMinutes ?? p.durationMinutes) || 60))),
      };
    });

    const mergedAccommodations = cartPlaceCandidates.filter(p => p.category === 'accommodation');
    const mergedDining = cartPlaceCandidates.filter(p => p.category === 'dining');
    const mergedAttractions = cartPlaceCandidates.filter(p => p.category === 'attraction');
    const mergedRentals = cartPlaceCandidates.filter(p => p.category === 'rental');
    const candidatePlaces = {
      accommodation: mergedAccommodations, dining: mergedDining,
      attraction: mergedAttractions, rental: mergedRentals,
    };

    // Bổ sung vào special_requirements đoạn nhắc bắt buộc nếu có cart_items
    let effectiveSpecialRequirements = special_requirements || '';
    if (safeCartItems.length > 0) {
      const placeNames = safeCartItems.map((cItem: any) => {
        const p = cItem.place || cItem;
        return p.name || p.title || cItem.title;
      }).filter(Boolean).join(', ');

      const mandatoryNotice = `[ĐỊA ĐIỂM BẮT BUỘC TỪ GIỎ HÀNG DU KHÁCH]: Người dùng đã chọn trước các địa điểm: ${placeNames}. Sắp xếp đúng các địa điểm này một lần vào lịch trình và giữ nguyên google_place_id. Không thêm địa điểm khác.`;
      effectiveSpecialRequirements = effectiveSpecialRequirements
        ? `${effectiveSpecialRequirements}\n\n${mandatoryNotice}`
        : mandatoryNotice;
    }

    // 4. Generate AI itinerary using Gemini với cơ chế Timeout 7.5s & Fallback an toàn (chống Vercel 10s Serverless Timeout)
    const aiPromise = generateItinerary(
      {
        ...req.body,
        special_requirements: effectiveSpecialRequirements,
        start_date: correctedStartDate,
        end_date: correctedEndDate
      },
      weatherForecast,
      candidatePlaces
    );
    aiPromise.catch(() => {});

    let timeoutId: NodeJS.Timeout | undefined;
    const aiTimeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('AI_TIMEOUT_FALLBACK')), 7500);
    });

    let itinerary: GeneratedItinerary;
    try {
      itinerary = (await Promise.race([aiPromise, aiTimeoutPromise])) as GeneratedItinerary;
    } catch (err: any) {
      const errMsg = String(err?.message || '').toLowerCase();
      if (
        err?.message === 'AI_TIMEOUT_FALLBACK' ||
        errMsg.includes('timeout') ||
        errMsg.includes('overloaded') ||
        errMsg.includes('503') ||
        errMsg.includes('504') ||
        errMsg.includes('resource exhausted') ||
        errMsg.includes('rate limit')
      ) {
        console.warn('[TripsRouter] AI tạo lịch trình mất hơn 7.5s hoặc quá tải, kích hoạt Fallback địa điểm thực tế ngay lập tức để không bị Vercel 10s timeout...', err?.message);
        itinerary = buildRichPlacesFallback(
          destination_city,
          correctedStartDate,
          correctedEndDate,
          parseFloat(budget_total) || 5000000,
          parseInt(traveler_count || '1') || 1,
          preferences || {},
          effectiveSpecialRequirements,
          candidatePlaces
        );
      } else {
        throw err;
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    // Mã tham gia: tái dùng mã VIVU còn hạn của bản nháp, nếu không có thì sinh mã mới (không trùng)
    itinerary.days = scheduleSelectedPlaces(itinerary, cartPlaceCandidates, correctedStartDate, daysCount);

    const aiExistingDraftPrefs = asObject(existingDraftTrip?.preferences);
    const aiInviteSeed = seedTripInvites(aiExistingDraftPrefs, req.user!.id, pickActiveInviteCode(aiExistingDraftPrefs) || await generateUniqueInviteCode());

    const enrichedPreferences = {
      ...aiExistingDraftPrefs,
      ...(preferences || {}),
      invite_code: aiInviteSeed.invite_code,
      pending_invites: aiInviteSeed.pending_invites,
      is_ai_pro: isAiPro,
      use_local_data: isAiPro,
      ai_tier: isAiPro ? 'pro' : 'standard',
      use_pro_workspace: Boolean(req.body.use_pro_workspace || preferences?.use_pro_workspace),
      pro_credit_consumed: Boolean(existingDraftTrip?.preferences?.pro_credit_consumed),
      quota_consumed: Boolean(existingDraftTrip?.preferences?.quota_consumed)
    };

    // 5. Save trip to Supabase
    let trip: any;
    if (existingDraftTrip) {
      // Tái sử dụng chính bản ghi draft_id: Update thông tin mới, giữ nguyên trip_collaborators 100%
      const { data: updatedTrip, error: updateErr } = await supabaseAdmin
        .from('trips')
        .update({
          title: title || `Chuyến đi ${destination_city}`,
          destination_city,
          destination_province: destination_city,
          start_date: correctedStartDate,
          end_date: correctedEndDate,
          budget_total: parseFloat(budget_total),
          ...budgetPatch,
          traveler_count: parseInt(traveler_count || '1'),
          traveler_type: traveler_type || TravelerType.SOLO,
          preferences: enrichedPreferences,
          health_conditions: health_conditions || '',
          special_requirements: effectiveSpecialRequirements,
          status: TripStatus.DRAFT
        })
        .eq('id', existingDraftTrip.id)
        .select()
        .single();

      if (updateErr || !updatedTrip) {
        throw updateErr || new Error('Failed to update draft trip record in AI mode');
      }
      trip = updatedTrip;
      createdTripId = existingDraftTrip.id;

      // Xóa các items và ngày itinerary_days cũ của draft_id (nếu có) để chuẩn bị tạo các ngày mới theo lịch trình vừa chốt
      const { data: oldDays } = await supabaseAdmin
        .from('itinerary_days')
        .select('id')
        .eq('trip_id', existingDraftTrip.id);
      if (oldDays && oldDays.length > 0) {
        const oldDayIds = oldDays.map(d => d.id);
        await supabaseAdmin
          .from('itinerary_items')
          .delete()
          .in('day_id', oldDayIds);
      }
      const { error: delDaysErr } = await supabaseAdmin
        .from('itinerary_days')
        .delete()
        .eq('trip_id', existingDraftTrip.id);

      if (delDaysErr) {
        console.error('[CreateTripAI] Failed to delete old itinerary_days:', delDaysErr.message);
      }
    } else {
      const { data: newTrip, error: tripError } = await supabaseAdmin
        .from('trips')
        .insert({
          user_id: req.user!.id,
          title: title || `Chuyến đi ${destination_city}`,
          destination_city,
          destination_province: destination_city,
          start_date: correctedStartDate,
          end_date: correctedEndDate,
          budget_total: parseFloat(budget_total),
          ...budgetPatch,
          traveler_count: parseInt(traveler_count || '1'),
          traveler_type: traveler_type || TravelerType.SOLO,
          preferences: enrichedPreferences,
          health_conditions: health_conditions || '',
          special_requirements: effectiveSpecialRequirements,
          status: TripStatus.DRAFT
        })
        .select()
        .single();

      if (tripError || !newTrip) {
        throw tripError || new Error('Failed to create trip record');
      }
      trip = newTrip;
      createdTripId = trip.id;
    }

    // Liên kết toàn bộ tin nhắn chat chung cũ (với trip_id IS NULL) sang chuyến đi mới này
    const { error: chatLinkErr } = await supabaseAdmin
      .from('trip_chat_messages')
      .update({ trip_id: trip.id })
      .eq('user_id', req.user!.id)
      .is('trip_id', null);

    if (chatLinkErr) {
      console.error('[CreateTrip] Failed to associate chat history with new trip:', chatLinkErr.message);
    } else {
      console.log(`[CreateTrip] Successfully associated general chat history with trip ${trip.id}`);
    }

    // 6. Tối ưu hóa: Sinh UUID client-side và lưu song song các ngày và hoạt động (Parallel DB Writes)
    const validPartnerIds = new Set(relevantPartners.map(p => p.id));

    const daysToInsert = itinerary.days.map((day, idx) => {
      let validDate = day.date;
      if (!validDate || !/^\d{4}-\d{2}-\d{2}$/.test(validDate)) {
        const d = new Date(correctedStartDate);
        d.setDate(d.getDate() + idx);
        validDate = d.toISOString().split('T')[0];
      }
      return {
        id: crypto.randomUUID(),
        trip_id: trip.id,
        day_number: Number(day.day_number) || idx + 1,
        date: validDate,
        weather_summary: { note: day.weather_note || 'Trời đẹp' }
      };
    });

    const itemsToInsert: any[] = [];
    itinerary.days.forEach(day => {
      const dbDay = daysToInsert.find(d => Number(d.day_number) === Number(day.day_number));
      if (!dbDay) return;

      day.items.forEach(item => {
        let itemLat = (item.lat !== undefined && item.lat !== null && item.lat !== 0 && !isNaN(Number(item.lat))) ? Number(item.lat) : null;
        let itemLng = (item.lng !== undefined && item.lng !== null && item.lng !== 0 && !isNaN(Number(item.lng))) ? Number(item.lng) : null;
        let itemAddress = item.address || '';
        let itemBookingUrl = '';

        if (item.google_place_id) {
          const matched = [
            ...mergedAccommodations,
            ...mergedDining,
            ...mergedAttractions,
            ...mergedRentals
          ].find(c => c.google_place_id === item.google_place_id);
          
          if (matched) {
            if (itemLat === null && matched.lat && matched.lat !== 0) itemLat = matched.lat;
            if (itemLng === null && matched.lng && matched.lng !== 0) itemLng = matched.lng;
            if (!itemAddress) itemAddress = matched.address;
            itemBookingUrl = matched.booking_url || '';
          }
        }

        let itemPartnerId: string | null = null;
        if (item.google_place_id && item.google_place_id.startsWith('partner_')) {
          const candidateId = item.google_place_id.replace('partner_', '');
          if (validPartnerIds.has(candidateId)) {
            itemPartnerId = candidateId;
          }
        }

        const rawType = String(item.item_type || '').toLowerCase();
        let normalizedItemType: 'accommodation' | 'transport' | 'dining' | 'attraction' | 'rental' | 'experience' = 'attraction';
        if (['accommodation', 'transport', 'dining', 'attraction', 'rental', 'experience'].includes(rawType)) {
          normalizedItemType = rawType as any;
        } else if (rawType === 'activity' || rawType === 'sightseeing' || rawType === 'entertainment') {
          normalizedItemType = 'attraction';
        } else if (rawType === 'food' || rawType === 'restaurant') {
          normalizedItemType = 'dining';
        } else if (rawType === 'hotel' || rawType === 'stay') {
          normalizedItemType = 'accommodation';
        } else {
          normalizedItemType = 'experience';
        }

        let itemDescription = item.description || itemAddress || '';
        let itemI18n: Record<string, any> = { ...((item as any).i18n || {}) };
        if (itemPartnerId) {
          itemI18n = {
            ...itemI18n,
            is_pro_partner: true,
            pro_badge: 'Dữ liệu Pro'
          };
          delete itemI18n.pro_privilege;
        } else {
          delete itemI18n.is_pro_partner;
          delete itemI18n.pro_badge;
          delete itemI18n.pro_privilege;
        }

        itemsToInsert.push({
          day_id: dbDay.id, // Sử dụng UUID đã sinh ở trên để liên kết
          partner_id: itemPartnerId, // Chỉ lưu khi partner_id thực sự tồn tại trong DB
          item_type: normalizedItemType,
          title: item.title,
          description: itemDescription,
          start_time: formatTimeForDb(item.start_time),
          end_time: formatTimeForDb(item.end_time),
          location_name: item.title,
          location_lat: itemLat,
          location_lng: itemLng,
          google_place_id: item.google_place_id || null,
          estimated_cost: parseOptionalCost(item.estimated_cost, false),
          booking_url: itemBookingUrl || null,
          order_index: item.order_index,
          status: 'planned',
          i18n: itemI18n
        });
      });
    });

    // Ghi itinerary_days trước để tránh lỗi vi phạm RLS policy do race condition khi check foreign key ở itinerary_items
    const daysResult = await supabaseAdmin.from('itinerary_days').insert(daysToInsert);
    if (daysResult.error) throw daysResult.error;

    const itemsResult = itemsToInsert.length > 0 
      ? await supabaseAdmin.from('itinerary_items').insert(itemsToInsert) 
      : { error: null };
    if (itemsResult.error) throw itemsResult.error;

    // Lưu các cart_items vào bảng trip_cart_items sau khi tạo trip thành công
    if (safeCartItems.length > 0) {
      if (existingDraftTrip) {
        await supabaseAdmin.from('trip_cart_items').delete().eq('trip_id', trip.id);
      }
      const cartPayload = safeCartItems.map((cItem: any) => {
        const place = cItem.place || cItem;
        const rawPlaceId = cItem.partner_id || place.partner_id || place.google_place_id || place.id || null;
        let partnerId: string | null = null;
        if (isAiPro && rawPlaceId) {
          const cleanId = String(rawPlaceId).replace('partner_', '');
          const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
          if (uuidRegex.test(cleanId) && validPartnerIds.has(cleanId)) {
            partnerId = cleanId;
          }
        }

        return {
          trip_id: trip.id,
          partner_id: partnerId,
          custom_cost: cItem.custom_cost === null ? null : parseOptionalCost(cItem.custom_cost ?? place.estimated_cost, false),
          pricing_option: cItem.pricing_option === 'manual' ? 'manual' : 'auto',
          notes: place.name || cItem.notes || place.address || '',
        };
      });

      const { error: cartInsertErr } = await supabaseAdmin
        .from('trip_cart_items')
        .insert(cartPayload);
      if (cartInsertErr) {
        console.error('[CreateTripAI] Failed to save trip_cart_items:', cartInsertErr.message);
      }
    }

    // Deduct trip quota safely (Pro or Free): CHỈ trừ khi KHÔNG phải bản nháp đang chọn giỏ/mời nhóm (!isDraftOnly)
    if (!isDraftOnly) {
      const deductResult = await deductTripQuota(userId, isAiPro, existingDraftTrip, trip.id, profile);
      if (!deductResult.success) {
        if (!existingDraftTrip && deductResult.safeToDelete) {
          await supabaseAdmin.from('trips').delete().eq('id', trip.id);
        }
        return res.status(deductResult.status || 403).json({
          error: typeof deductResult.error === 'string' ? deductResult.error : ((deductResult.error as any)?.message || 'Lỗi cập nhật hạn mức chuyến đi'),
          code: deductResult.code,
          requires_premium: deductResult.status === 403 && isAiPro
        });
      }
      if (deductResult.deducted) {
        quotaDeducted = true;
      }
    }

    // Log partner booking events
    for (const item of itemsToInsert) {
      if (item.google_place_id && item.google_place_id.startsWith('partner_')) {
        const partnerId = item.google_place_id.replace('partner_', '');
        await logPartnerEvent(partnerId, 'booking', trip.id, req.user!.id, { item_type: item.item_type });
      }
    }

    // Log impressions for all partner candidates sent to AI
    for (const partner of relevantPartners) {
      await logPartnerEvent(partner.id, 'impression', trip.id, req.user!.id, {});
    }

    // Fetch the full assembled trip details to return
    const { data: fullTrip } = await supabaseAdmin
      .from('trips')
      .select('*')
      .eq('id', trip.id)
      .single();

    const dbDaysWithItems = daysToInsert
      .sort((a, b) => a.day_number - b.day_number)
      .map(day => ({
        ...day,
        items: itemsToInsert.filter(item => item.day_id === day.id)
      }));

    return res.status(201).json(buildCreatedTripResponse(trip, fullTrip, enrichedPreferences, dbDaysWithItems, isAiPro, quotaDeducted));
  } catch (error: any) {
    console.error('Error generating trip:', error);

    // Rollback quota nếu đã trừ thành công trong phiên này nhưng gặp lỗi xử lý sau đó
    const quotaRefunded = !quotaDeducted || await rollbackTripQuota(userId, isAiPro, createdTripId);

    // Rollback trip record, itinerary_days mid-generation
    if (createdTripId && quotaRefunded) {
      try {
        await supabaseAdmin.from('itinerary_days').delete().eq('trip_id', createdTripId);
        if (!existingDraftTrip) {
          await supabaseAdmin.from('trips').delete().eq('id', createdTripId);
          console.log(`[Rollback] Cleaned up orphan trip and days for ${createdTripId}`);
        } else {
          console.log(`[Rollback] Cleaned up newly generated days for draft trip ${createdTripId}, kept draft trip and collaborators intact`);
        }
      } catch (rbErr: any) {
        console.error('[Rollback] Failed to delete orphan trip/days:', rbErr.message);
      }
    }

    const statusCode = error?.status || (typeof error?.message === 'string' && error.message.includes('503') ? 503 : (typeof error?.message === 'string' && error.message.includes('429') ? 429 : 500));
    const rawError = error?.message || error?.error?.message || error?.error || error;
    const userMessage = typeof rawError === 'string'
      ? rawError
      : (typeof rawError?.message === 'string'
        ? rawError.message
        : 'Không thể tạo lịch trình bằng AI lúc này. Vui lòng thử lại sau ít phút.');

    const errorCode = typeof error?.code === 'string'
      ? error.code
      : (typeof error?.error?.code === 'string' || typeof error?.error?.code === 'number'
        ? String(error.error.code)
        : (statusCode === 503 ? 'AI_OVERLOADED' : (statusCode === 429 ? 'AI_RATE_LIMIT' : 'AI_SERVICE_ERROR')));

    const errorDetails = typeof error?.details === 'string'
      ? error.details
      : (typeof error?.message === 'string' ? error.message : undefined);

    return res.status(statusCode).json({
      success: false,
      error: userMessage,
      code: errorCode,
      details: errorDetails
    });
  }
});

// PUT /api/trips/:id - Edit trip details (e.g. status)
router.put('/:id', requireAuth, async (req: any, res: Response) => {
  const tripId = req.params.id;

  try {
    const { data: currentTrip } = await supabaseAdmin
      .from('trips')
      .select('*')
      .eq('id', tripId)
      .maybeSingle();

    if (!currentTrip) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    const access = await verifyTripAccess(tripId, req.user!.id, Boolean(req.isAdmin));
    const canEdit = access.isOwner || Boolean(req.isAdmin) || access.role === 'owner' || access.role === 'admin' || access.role === 'editor';
    if (!canEdit) {
      return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa chuyến đi này' });
    }

    const {
      title,
      description,
      destination_city,
      start_date,
      end_date,
      budget_total,
      traveler_count,
      traveler_type,
      is_public,
      status,
      cover_image_url,
      notes,
      preferences,
      budget_breakdown
    } = req.body;

    const updatePayload: Record<string, any> = {};
    if (title !== undefined) updatePayload.title = String(title).trim();
    if (description !== undefined) updatePayload.description = description;
    if (destination_city !== undefined) updatePayload.destination_city = destination_city;
    if (start_date !== undefined) updatePayload.start_date = start_date;
    if (end_date !== undefined) updatePayload.end_date = end_date;
    if (budget_total !== undefined) updatePayload.budget_total = parseFloat(budget_total);
    if (traveler_count !== undefined) updatePayload.traveler_count = parseInt(traveler_count);
    if (traveler_type !== undefined) updatePayload.traveler_type = traveler_type;
    if (is_public !== undefined) updatePayload.is_public = !!is_public;
    if (cover_image_url !== undefined) updatePayload.cover_image_url = cover_image_url;
    if (notes !== undefined) updatePayload.notes = notes;
    if (preferences !== undefined) {
      updatePayload.preferences = typeof preferences === 'object' && preferences !== null
        ? { ...(currentTrip.preferences || {}), ...preferences }
        : preferences;
    }
    if (budget_breakdown !== undefined) {
      updatePayload.budget_breakdown = budget_breakdown;
    }

    if (status !== undefined) {
      const allowedStatuses = [TripStatus.DRAFT, TripStatus.ACTIVE, TripStatus.COMPLETED, TripStatus.ARCHIVED];
      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({ error: `Trạng thái không hợp lệ: ${status}` });
      }

      // State machine validation: fetch current trip status
      if (currentTrip.status !== status) {
        const allowedNext = VALID_TRIP_TRANSITIONS[currentTrip.status] || [];
        if (!allowedNext.includes(status)) {
          return res.status(400).json({
            error: `Không thể chuyển trạng thái từ '${currentTrip.status}' sang '${status}'. Các trạng thái tiếp theo hợp lệ: ${allowedNext.join(', ')}`
          });
        }
      }

      updatePayload.status = status;
    }

    updatePayload.updated_at = new Date().toISOString();

    const { data: trip, error } = await supabaseAdmin
      .from('trips')
      .update(updatePayload)
      .eq('id', tripId)
      .select()
      .single();

    if (error) throw error;

    // Auto-log activity
    await logActivity(tripId, req.user!.id, 'save_schedule', trip?.title || currentTrip.title);

    return res.json(trip);
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to update trip metadata', details: error.message });
  }
});

// DELETE /api/trips/:id - Delete a trip
router.delete('/:id', requireAuth, async (req: any, res: Response) => {
  const tripId = req.params.id;

  try {
    const { data: currentTrip } = await supabaseAdmin
      .from('trips')
      .select('user_id')
      .eq('id', tripId)
      .maybeSingle();

    if (!currentTrip) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    if (currentTrip.user_id !== req.user!.id && !req.isAdmin) {
      return res.status(403).json({ error: 'Bạn không có quyền xóa chuyến đi này' });
    }

    const { error } = await supabaseAdmin
      .from('trips')
      .delete()
      .eq('id', tripId);

    if (error) throw error;
    return res.json({ success: true, message: 'Trip deleted successfully' });
  } catch (error: any) {
    return res.status(500).json({ error: 'Failed to delete trip', details: error.message });
  }
});

// POST /api/trips/:id/upgrade-pro - Nâng cấp 1 chuyến đi hiện có từ Free lên Pro (dùng 1 lượt Pro)
router.post('/:id/upgrade-pro', requireAuth, async (req: any, res: Response) => {
  try {
    const tripId = req.params.id;
    const userId = req.user!.id;

    // Lấy trip theo :id
    const { data: trip, error: tripError } = await supabaseAdmin
      .from('trips')
      .select('*')
      .eq('id', tripId)
      .maybeSingle();

    if (tripError || !trip) {
      return res.status(404).json({ error: 'Không tìm thấy chuyến đi' });
    }

    // Kiểm tra quyền: trip.user_id === req.user.id
    if (trip.user_id !== userId) {
      return res.status(403).json({ error: 'Bạn không phải chủ sở hữu chuyến đi này' });
    }

    // Nếu trip đã là Pro, báo lỗi 400
    if (trip.preferences?.is_ai_pro === true || trip.preferences?.ai_tier === 'pro') {
      return res.status(400).json({ error: 'Chuyến đi này đã được nâng cấp lên Pro trước đó.' });
    }

    // Lấy profile và kiểm tra lượt Pro khả dụng
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    const isAdmin = req.isAdmin === true || profile?.role === UserRole.ADMIN;

    const updatedPreferences = {
      ...(trip.preferences || {}),
      is_ai_pro: true,
      ai_tier: 'pro',
      use_local_data: true,
      pro_credit_consumed: true,
    };

    // Nếu là admin: bypass trừ lượt, cập nhật trip trực tiếp
    if (isAdmin) {
      const { error: updateTripErr } = await supabaseAdmin
        .from('trips')
        .update({
          preferences: updatedPreferences,
          updated_at: new Date().toISOString(),
        })
        .eq('id', trip.id);

      if (updateTripErr) {
        throw updateTripErr;
      }

      return res.json({
        success: true,
        message: 'Nâng cấp chuyến đi lên Pro thành công!',
        remainingTrips: 9999,
        trip: { ...trip, preferences: updatedPreferences },
      });
    }

    // Kiểm tra sơ bộ lượt Pro
    const proInfo = getProCredits(profile, new Date());
    if (proInfo.total <= 0 && !await getAnnualProUntil(userId)) {
      return res.status(403).json({
        error: 'Bạn không còn lượt Pro khả dụng. Vui lòng mua thêm gói để nâng cấp chuyến đi này!',
        requires_premium: true,
      });
    }

    let remainingAfter = proInfo.total;

    // 1. Ưu tiên gọi RPC atomic: upgrade_trip_to_pro (thực hiện tất cả trong 1 transaction trên DB)
    const { data: rpcUpgradeRemaining, error: rpcUpgradeErr } = await supabaseAdmin.rpc('upgrade_trip_to_pro', {
      p_trip_id: tripId,
      p_user_id: userId,
    });

    if (!rpcUpgradeErr) {
      remainingAfter = Number(rpcUpgradeRemaining ?? 0);
      return res.json({
        success: true,
        message: 'Nâng cấp chuyến đi lên Pro thành công!',
        remainingTrips: remainingAfter,
        trip: { ...trip, preferences: updatedPreferences },
      });
    }

    // Xử lý các mã lỗi nghiệp vụ từ upgrade_trip_to_pro
    const upgradeErrMsg = rpcUpgradeErr.message || '';
    if (upgradeErrMsg.includes('NO_PRO_CREDIT')) {
      return res.status(403).json({
        error: 'Bạn không còn lượt Pro khả dụng. Vui lòng mua thêm gói để nâng cấp chuyến đi này!',
        requires_premium: true,
      });
    }
    if (upgradeErrMsg.includes('ALREADY_PRO')) {
      return res.status(400).json({ error: 'Chuyến đi này đã được nâng cấp lên Pro trước đó.' });
    }
    if (upgradeErrMsg.includes('NOT_OWNER')) {
      return res.status(403).json({ error: 'Bạn không phải chủ sở hữu chuyến đi này' });
    }
    if (upgradeErrMsg.includes('TRIP_NOT_FOUND')) {
      return res.status(404).json({ error: 'Không tìm thấy chuyến đi' });
    }

    // Nếu không phải lỗi thiếu hàm (PGRST202), ném 500
    const isUpgradeRpcMissing =
      rpcUpgradeErr.code === 'PGRST202' ||
      upgradeErrMsg.includes('Could not find the function') ||
      upgradeErrMsg.includes('function public.upgrade_trip_to_pro');

    if (!isUpgradeRpcMissing) {
      console.error('[UpgradePro] Unexpected error from upgrade_trip_to_pro:', rpcUpgradeErr);
      return res.status(500).json({ error: 'Lỗi nâng cấp chuyến đi: ' + upgradeErrMsg });
    }

    // 2. NHÁNH AN TOÀN KHI RPC upgrade_trip_to_pro CHƯA CÓ TRÊN DB:
    // (1) Trừ lượt bằng RPC consume_pro_credit (atomic trên profile)
    let wasMonthlyDeducted = false;
    const now = new Date();
    if (profile?.premium_until && new Date(profile.premium_until) > now && (profile?.monthly_credits ?? 0) > 0) {
      wasMonthlyDeducted = true;
    }

    const { data: rpcRemaining, error: rpcErr } = await supabaseAdmin.rpc('consume_pro_credit', {
      p_user_id: userId,
    });

    if (rpcErr) {
      // NẾU RPC ném NO_PRO_CREDIT: trả 403 NGAY LẬP TỨC, TUYỆT ĐỐI KHÔNG FALLBACK DÙNG PROFILE STALE!
      if (rpcErr.message?.includes('NO_PRO_CREDIT')) {
        return res.status(403).json({
          error: 'Bạn không còn lượt Pro khả dụng. Vui lòng mua thêm gói để nâng cấp chuyến đi này!',
          requires_premium: true,
        });
      }

      // Chỉ fallback thủ công khi RPC consume_pro_credit cũng thiếu hàm trong DB
      const isConsumeMissing = rpcErr.code === 'PGRST202' || rpcErr.message?.includes('Could not find the function');
      if (!isConsumeMissing) {
        console.error('[UpgradePro] Unexpected consume_pro_credit error:', rpcErr);
        return res.status(500).json({ error: 'Lỗi nâng cấp chuyến đi: ' + rpcErr.message });
      }

      // Fallback thủ công an toàn: đọc LẠI profile tươi từ DB, trừ bằng optimistic concurrency
      const { data: freshProf } = await supabaseAdmin
        .from('profiles')
        .select('pro_credits, monthly_credits, premium_until')
        .eq('id', userId)
        .maybeSingle();

      const freshNow = new Date();
      const hasActiveMonthly = Boolean(
        freshProf?.premium_until && new Date(freshProf.premium_until) > freshNow && (freshProf?.monthly_credits ?? 0) > 0
      );

      if (hasActiveMonthly) {
        wasMonthlyDeducted = true;
        const currentMonthly = freshProf?.monthly_credits ?? 0;
        const { data: upRes, error: upErr } = await supabaseAdmin
          .from('profiles')
          .update({ monthly_credits: currentMonthly - 1, updated_at: new Date().toISOString() })
          .eq('id', userId)
          .eq('monthly_credits', currentMonthly)
          .select();

        if (upErr || !upRes || upRes.length === 0) {
          return res.status(403).json({
            error: 'Bạn không còn lượt Pro khả dụng. Vui lòng mua thêm gói để nâng cấp chuyến đi này!',
            requires_premium: true,
          });
        }
        remainingAfter = (freshProf?.pro_credits ?? 0) + (currentMonthly - 1);
      } else if ((freshProf?.pro_credits ?? 0) > 0) {
        wasMonthlyDeducted = false;
        const currentPro = freshProf?.pro_credits ?? 0;
        const { data: upRes, error: upErr } = await supabaseAdmin
          .from('profiles')
          .update({ pro_credits: currentPro - 1, updated_at: new Date().toISOString() })
          .eq('id', userId)
          .eq('pro_credits', currentPro)
          .select();

        if (upErr || !upRes || upRes.length === 0) {
          return res.status(403).json({
            error: 'Bạn không còn lượt Pro khả dụng. Vui lòng mua thêm gói để nâng cấp chuyến đi này!',
            requires_premium: true,
          });
        }
        remainingAfter = currentPro - 1;
      } else {
        return res.status(403).json({
          error: 'Bạn không còn lượt Pro khả dụng. Vui lòng mua thêm gói để nâng cấp chuyến đi này!',
          requires_premium: true,
        });
      }
    } else {
      remainingAfter = Number(rpcRemaining ?? 0);
    }

    // (2) Cập nhật preferences của chuyến đi
    const { error: updateTripErr } = await supabaseAdmin
      .from('trips')
      .update({
        preferences: updatedPreferences,
        updated_at: new Date().toISOString(),
      })
      .eq('id', trip.id);

    if (updateTripErr) {
      console.error('[UpgradePro] Update trip failed after credit deduction, refunding credit...', updateTripErr);
      // HOÀN LẠI LƯỢT ĐÃ TRỪ VÀO ĐÚNG VÍ
      const { error: refundRpcErr } = await supabaseAdmin.rpc('refund_pro_credit', {
        p_user_id: userId,
        p_to_monthly: wasMonthlyDeducted,
      });

      if (refundRpcErr) {
        const { data: pRefund } = await supabaseAdmin
          .from('profiles')
          .select('pro_credits, monthly_credits')
          .eq('id', userId)
          .maybeSingle();

        if (wasMonthlyDeducted) {
          await supabaseAdmin
            .from('profiles')
            .update({ monthly_credits: (pRefund?.monthly_credits ?? 0) + 1, is_premium: true })
            .eq('id', userId);
        } else {
          await supabaseAdmin
            .from('profiles')
            .update({ pro_credits: (pRefund?.pro_credits ?? 0) + 1, is_premium: true })
            .eq('id', userId);
        }
      }
      throw updateTripErr;
    }

    return res.json({
      success: true,
      message: 'Nâng cấp chuyến đi lên Pro thành công!',
      remainingTrips: remainingAfter,
      trip: { ...trip, preferences: updatedPreferences },
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Lỗi nâng cấp chuyến đi: ' + err.message });
  }
});

async function saveChatMessage(
  tripId: string | null,
  userId: string,
  role: 'user' | 'model',
  content: string,
) {
  try {
    await supabaseAdmin.from('trip_chat_messages').insert({
      trip_id: tripId,
      user_id: userId,
      role,
      content,
    });
  } catch (err: any) {
    console.warn('[saveChatMessage] Failed to save chat message to DB (table may not exist yet):', err.message);
  }
}


// GET /api/trips/:id/chat - Lấy lịch sử trò chuyện của chuyến đi
router.get('/:id/chat', requireAuth, async (req: any, res: Response) => {
  const tripId = req.params.id;
  try {
    const { data: messages, error } = await supabaseAdmin
      .from('trip_chat_messages')
      .select('role, content, created_at')
      .eq('trip_id', tripId)
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: true });

    if (error) throw error;

    return res.json({
      success: true,
      messages: messages || []
    });
  } catch (err: any) {
    console.warn('[GetTripChatHistory] Error:', err.message);
    return res.json({ success: true, messages: [] });
  }
});

// POST /api/trips/chat - Trò chuyện chung không có ngữ cảnh chuyến đi
router.post('/chat', requireAuth, aiChatLimiter, async (req: any, res: Response) => {
  const { message, history } = req.body;

  if (!message) {
    return res.status(400).json({ error: 'message is required' });
  }

  try {
    // Save user message
    await saveChatMessage(null, req.user!.id, ChatMessageRole.USER, message);

    const responseText = await chatWithItinerary(message, history || []);
    await saveChatMessage(null, req.user!.id, ChatMessageRole.MODEL, responseText);
    return res.json({ success: true, responseText });
  } catch (error: any) {
    console.error(`[General Chat Route] Error: ${error.message}`, error.stack);
    return res.status(500).json({ error: `Failed to process general chat with AI. Details: ${error.message}` });
  }
});

// POST /api/trips/:id/chat - Trò chuyện trong chuyến đi có ngữ cảnh
router.post('/:id/chat', requireAuth, aiChatLimiter, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  const tripId = req.params.id;
  const { message, history } = req.body;

  if (!message) {
    return res.status(400).json({ error: 'message is required' });
  }

  try {
    // 1. Lấy thông tin chuyến đi trước để kiểm tra quyền Pro theo chuyến
    const { data: trip, error: tripError } = await client.from('trips').select('*').eq('id', tripId).single();
    if (tripError || !trip) return res.status(404).json({ error: 'Trip not found' });
    const canReadExpenses = trip.user_id === req.user!.id || req.isAdmin === true || req.user!.role === UserRole.ADMIN
      || (await verifyTripAccess(tripId, req.user!.id)).hasAccess;

    // Save user message
    await saveChatMessage(tripId, req.user!.id, 'user', message);

    // 2. Lấy danh sách các ngày
    const { data: dbDays } = await client
      .from('itinerary_days')
      .select('*')
      .eq('trip_id', tripId)
      .order('day_number', { ascending: true });
    
    let previousSnapshot: GeneratedItinerary | undefined;
    let scheduledItems: Array<{ estimated_cost?: number | null }> | undefined;
    let weatherForecast: any[] = [];
    if (dbDays && dbDays.length > 0) {
      const dayIds = dbDays.map(d => d.id);
      // Lấy danh sách các hoạt động
      const { data: dbItems, error: itemsError } = await client
        .from('itinerary_items')
        .select('*')
        .in('day_id', dayIds)
        .order('order_index', { ascending: true });

      if (!itemsError && dbItems) {
        const currentItems = dbItems.filter(item => item.status !== 'replaced' && item.status !== 'skipped');
        scheduledItems = currentItems;
        const estimatedTotal = currentItems.reduce((sum, item) => sum + (Number(item.estimated_cost) || 0), 0);
        previousSnapshot = {
          days: dbDays.map(d => ({
            day_number: d.day_number,
            date: d.date,
            weather_note: d.weather_summary?.note || '',
            items: currentItems.filter(item => item.day_id === d.id)
          })),
          budget_summary: {
            estimated_total: estimatedTotal,
            remaining: Number(trip.budget_total) - estimatedTotal,
          }
        };
      }
      
      const { lat, lng } = getCityCoordinates(trip.destination_city);
      try {
        weatherForecast = await getWeatherForecast(lat, lng, trip.start_date, trip.end_date);
      } catch (err) {
        console.warn('[Trip Chat Route] Weather fetch failed, continuing without weather:', err);
      }
    }

    const budget = canReadExpenses ? buildTripChatBudget(trip.budget_total, trip.budget_breakdown, scheduledItems) : undefined;
    const responseText = await chatWithItinerary(message, history || [], trip, previousSnapshot, weatherForecast, budget);
    await saveChatMessage(tripId, req.user!.id, ChatMessageRole.MODEL, responseText);
    return res.json({ success: true, responseText });
  } catch (error: any) {
    console.error(`[Trip Chat Route] Error: ${error.message}`, error.stack);
    return res.status(500).json({ error: `Failed to process chat with AI. Details: ${error.message}` });
  }
});

// 1. POST /api/trips/:id/disruptions/preview - Gợi ý lịch trình thích ứng (Chưa lưu DB)
router.post('/:id/disruptions/preview', requireAuth, aiChatLimiter, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  const tripId = req.params.id;
  const { disruption_type, description } = req.body;

  if (!disruption_type || !description) {
    return res.status(400).json({ error: 'disruption_type and description are required' });
  }

  try {
    // A. Lấy thông tin chuyến đi và lịch trình hiện tại
    const { data: trip, error: tripError } = await client.from('trips').select('*').eq('id', tripId).single();
    if (tripError || !trip) return res.status(404).json({ error: 'Trip not found' });

    if (trip.end_date) {
      const today = new Date().toISOString().split('T')[0];
      if (trip.end_date < today) {
        return res.status(400).json({
          error: `Chuyến đi này đã hết hạn (ngày kết thúc ${trip.end_date}). AI đã khóa quyền chỉnh sửa chuyến đi này. Bạn vui lòng tạo chuyến đi mới để tiếp tục dùng AI!`
        });
      }
    }

    const { data: dbDays, error: daysError } = await client
      .from('itinerary_days')
      .select('*')
      .eq('trip_id', tripId)
      .order('day_number', { ascending: true });
    
    if (daysError || !dbDays || dbDays.length === 0) {
      return res.status(400).json({ error: 'No itinerary days found for this trip' });
    }

    const dayIds = dbDays.map(d => d.id);
    const { data: dbItems, error: itemsError } = await client
      .from('itinerary_items')
      .select('*')
      .in('day_id', dayIds)
      .order('order_index', { ascending: true });

    if (itemsError || !dbItems) {
      return res.status(400).json({ error: 'No itinerary items found' });
    }

    // B. Xây dựng snapshot hiện tại
    const previousSnapshot = {
      days: dbDays.map(d => ({
        day_number: d.day_number,
        date: d.date,
        weather_note: d.weather_summary?.note || '',
        items: dbItems.filter(item => item.day_id === d.id)
      })),
      budget_summary: {
        estimated_total: dbItems.reduce((sum, item) => sum + (Number(item.estimated_cost) || 0), 0)
      }
    };

    // C. Gọi AI để lấy các phương án thay thế đề xuất
    const { lat, lng } = getCityCoordinates(trip.destination_city);
    const weatherForecast = await getWeatherForecast(lat, lng, trip.start_date, trip.end_date);
    
    // Quét toàn bộ địa điểm du lịch ứng viên trong 1 truy vấn duy nhất từ cache DB cho phương án thay thế
    const combinedRequirements = [trip.special_requirements, description].filter(Boolean).join('\n');
    const batchPlaces = await fetchCandidatePlacesForCity(
      trip.destination_city,
      lat,
      lng,
      trip.preferences,
      combinedRequirements,
      trip.title || '',
      parseFloat(trip.budget_total) || 5000000,
      parseInt(trip.traveler_count || '1') || 1
    );
 
    // Lấy đối tác liên quan (CHỈ KHI chuyến đi là Pro - Cách ly Pro/Free tuyệt đối)
    const tripIsPro = Boolean(trip.preferences?.is_ai_pro || trip.preferences?.ai_tier === 'pro');
    let relevantPartners: any[] = [];
    if (tripIsPro) {
      relevantPartners = await getRelevantPartners(
        trip.destination_city,
        lat,
        lng,
        trip.preferences || {},
        parseFloat(trip.budget_total) || 0,
        trip.start_date,
        trip.end_date,
        parseInt(trip.traveler_count || '1')
      );
    }
    const partnerCandidates = tripIsPro ? convertPartnersToPlaceCandidates(relevantPartners) : [];
 
    const mergedAccommodations = deduplicatePlaces([...partnerCandidates.filter(p => p.category === 'accommodation'), ...batchPlaces.accommodation]);
    const mergedDining = deduplicatePlaces([...partnerCandidates.filter(p => p.category === 'dining'), ...batchPlaces.dining]);
    const mergedAttractions = deduplicatePlaces([...partnerCandidates.filter(p => p.category === 'attraction'), ...batchPlaces.attraction]);
    const mergedRentals = deduplicatePlaces([...partnerCandidates.filter(p => p.category === 'rental'), ...batchPlaces.rental]);
 
    const candidatePlaces = { 
      accommodation: mergedAccommodations.slice(0, AI_CANDIDATE_LIMITS.ACCOMMODATION), 
      dining: mergedDining.slice(0, AI_CANDIDATE_LIMITS.DINING), 
      attraction: mergedAttractions.slice(0, AI_CANDIDATE_LIMITS.ATTRACTION), 
      rental: mergedRentals.slice(0, AI_CANDIDATE_LIMITS.RENTAL) 
    };

    const { itinerary: adaptedItinerary, diff } = await adaptItinerary(
      trip,
      previousSnapshot as any,
      disruption_type,
      description,
      weatherForecast,
      candidatePlaces
    );

    return res.json({
      success: true,
      adaptedItinerary,
      diff,
      previousSnapshot
    });
  } catch (error: any) {
    console.error('Preview adaptation failed:', error);
    return res.status(500).json({ error: 'Failed to adapt itinerary preview', details: error.message });
  }
});

// 2. POST /api/trips/:id/disruptions/apply - Lưu các hoạt động thay thế đã chọn
router.post('/:id/disruptions/apply', requireAuth, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  const tripId = req.params.id;
  const { disruption_type, description, day_id, selected_items, previous_snapshot } = req.body;

  if (!disruption_type || !description || !selected_items || !previous_snapshot) {
    return res.status(400).json({ error: 'Missing required parameters' });
  }

  try {
    // A. Lấy thông tin ngày trong database
    const { data: dbDays, error: daysError } = await client
      .from('itinerary_days')
      .select('*')
      .eq('trip_id', tripId)
      .order('day_number', { ascending: true });

    if (daysError || !dbDays || dbDays.length === 0) {
      return res.status(400).json({ error: 'No itinerary days found' });
    }

    // B. Xác định ngày bắt đầu bị ảnh hưởng
    let affectedDayNumber = 1;
    if (day_id) {
      const matchedDay = dbDays.find(d => d.id === day_id);
      if (matchedDay) affectedDayNumber = matchedDay.day_number;
    }

    // C. Lưu sự kiện sự cố (Resolved = true)
    const { data: disruptionEvent, error: disError } = await client
      .from('disruption_events')
      .insert({
        trip_id: tripId,
        day_id: day_id || null,
        disruption_type,
        description,
        resolved: true,
        resolution_summary: `Đã áp dụng các hoạt động thay thế được người dùng chọn.`
      })
      .select()
      .single();

    if (disError || !disruptionEvent) throw disError || new Error('Failed to save disruption event');

    // D. Ghi nhật ký revision
    const newSnapshot = {
      days: dbDays.map(d => ({
        day_number: d.day_number,
        date: d.date,
        weather_note: d.weather_summary?.note || '',
        items: selected_items.filter((item: any) => Number(item.day_number) === Number(d.day_number))
      }))
    };

    await supabaseAdmin
      .from('itinerary_revisions')
      .insert({
        trip_id: tripId,
        disruption_event_id: disruptionEvent.id,
        previous_snapshot,
        new_snapshot: newSnapshot
      });

    // E. Phân tích sự khác biệt (Diffing) để tránh chèn lặp các hoạt động không thay đổi
    const affectedDays = dbDays.filter(d => Number(d.day_number) >= affectedDayNumber);
    const affectedDayIds = affectedDays.map(d => d.id);

    let dbItems: any[] = [];
    if (affectedDayIds.length > 0) {
      const { data, error: itemsError } = await client
        .from('itinerary_items')
        .select('*')
        .in('day_id', affectedDayIds)
        .eq('status', 'planned');
      if (itemsError) throw itemsError;
      dbItems = data || [];
    }

    const normalizeString = (s: string) => {
      if (!s) return '';
      return s.trim().toLowerCase().replace(/\s+/g, ' ');
    };

    // F. Lấy tọa độ để fallback
    const { data: trip } = await client.from('trips').select('*').eq('id', tripId).single();
    const city = trip?.destination_city || 'Da Nang';
    const { lat, lng } = getCityCoordinates(city);

    // Fetch relevant partners to match booking_url (CHỈ KHI chuyến đi là Pro - Cách ly Pro/Free)
    const tripIsPro = Boolean(trip?.preferences?.is_ai_pro || trip?.preferences?.ai_tier === 'pro');
    const relevantPartners = tripIsPro ? await getRelevantPartners(
      city,
      lat,
      lng,
      trip?.preferences || {},
      parseFloat(trip?.budget_total) || 0,
      trip?.start_date,
      trip?.end_date,
      parseInt(trip?.traveler_count || '1')
    ) : [];

    const itemIdsToReplace: string[] = [];
    const dbItemsToUpdate: { dbItem: any; newItem: any }[] = [];
    const remainingItemsToInsert = [...selected_items];

    // 1. Phân loại các hoạt động không thay đổi (giữ nguyên)
    const unmatchedDbItems: any[] = [];
    dbItems.forEach((dbItem: any) => {
      const matchedDay = dbDays.find(d => d.id === dbItem.day_id);
      const dayNum = matchedDay ? matchedDay.day_number : null;

      const matchIndex = remainingItemsToInsert.findIndex((item: any) => 
        Number(item.day_number) === Number(dayNum) &&
        normalizeString(dbItem.title) === normalizeString(item.title)
      );

      if (matchIndex !== -1) {
        // Trùng khớp hoàn toàn -> Bỏ khỏi danh sách chèn mới
        remainingItemsToInsert.splice(matchIndex, 1);
      } else {
        // Không trùng khớp -> Hoạt động cũ bị sửa đổi hoặc xóa bỏ
        unmatchedDbItems.push(dbItem);
      }
    });

    // 2. Phân bổ hoạt động thay thế tại chỗ theo từng ngày
    affectedDayIds.forEach((dayId: string) => {
      const matchedDay = dbDays.find(d => d.id === dayId);
      const dayNum = matchedDay ? matchedDay.day_number : null;
      if (!dayNum) return;

      const dayDbItems = unmatchedDbItems.filter(item => item.day_id === dayId)
        .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
      
      const dayNewItems = remainingItemsToInsert.filter(item => Number(item.day_number) === Number(dayNum))
        .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));

      const minLen = Math.min(dayDbItems.length, dayNewItems.length);

      // Sửa đè trực tiếp (Update in place) cho các slot tương ứng
      for (let i = 0; i < minLen; i++) {
        dbItemsToUpdate.push({
          dbItem: dayDbItems[i],
          newItem: dayNewItems[i]
        });
      }

      // Các hoạt động dư ra ở bản cũ -> Đánh dấu là replaced (đã bị xóa/thay thế)
      for (let i = minLen; i < dayDbItems.length; i++) {
        itemIdsToReplace.push(dayDbItems[i].id);
      }
    });

    // 3. Thực thi cập nhật tại chỗ (Update)
    if (dbItemsToUpdate.length > 0) {
      for (const pair of dbItemsToUpdate) {
        let itemBookingUrl = pair.newItem.booking_url || null;
        if (pair.newItem.google_place_id && pair.newItem.google_place_id.startsWith('partner_')) {
          const matched = relevantPartners.find(p => `partner_${p.id}` === pair.newItem.google_place_id);
          if (matched) {
            itemBookingUrl = matched.booking_url || null;
          }
        }

        const { error: updateErr } = await client
          .from('itinerary_items')
          .update({
            item_type: pair.newItem.item_type,
            title: pair.newItem.title,
            description: pair.newItem.description || '',
            start_time: formatTimeForDb(pair.newItem.start_time),
            end_time: formatTimeForDb(pair.newItem.end_time),
            location_name: pair.newItem.title,
            location_lat: pair.newItem.location_lat || lat,
            location_lng: pair.newItem.location_lng || lng,
            google_place_id: pair.newItem.google_place_id || null,
            estimated_cost: parseOptionalCost(pair.newItem.estimated_cost),
            booking_url: itemBookingUrl,
            order_index: pair.newItem.order_index
          })
          .eq('id', pair.dbItem.id);

        if (updateErr) throw updateErr;

        // Log đối tác nếu có
        if (pair.newItem.google_place_id && pair.newItem.google_place_id.startsWith('partner_')) {
          const partnerId = pair.newItem.google_place_id.replace('partner_', '');
          await logPartnerEvent(partnerId, 'booking', tripId, req.user!.id, { item_type: pair.newItem.item_type, disruption_applied: true });
        }
      }
    }

    // 4. Thực thi đánh dấu các hoạt động bị xóa hẳn
    if (itemIdsToReplace.length > 0) {
      const { error: updateError } = await client
        .from('itinerary_items')
        .update({ status: 'replaced' })
        .in('id', itemIdsToReplace);

      if (updateError) throw updateError;
    }

    // 5. Thực thi chèn các hoạt động mới hoàn toàn (nếu số lượng hoạt động mới nhiều hơn cũ)
    const finalItemsToInsert: any[] = [];
    remainingItemsToInsert.forEach((item: any) => {
      // Bỏ qua các hoạt động đã được update tại chỗ
      const isAlreadyUpdated = dbItemsToUpdate.some(pair => pair.newItem === item);
      if (isAlreadyUpdated) return;

      const dbDay = dbDays.find(d => Number(d.day_number) === Number(item.day_number));
      if (!dbDay) return;

      let itemBookingUrl = item.booking_url || null;
      if (item.google_place_id && item.google_place_id.startsWith('partner_')) {
        const matched = relevantPartners.find(p => `partner_${p.id}` === item.google_place_id);
        if (matched) {
          itemBookingUrl = matched.booking_url || null;
        }
      }

      finalItemsToInsert.push({
        day_id: dbDay.id,
        item_type: item.item_type,
        title: item.title,
        description: item.description || '',
        start_time: formatTimeForDb(item.start_time),
        end_time: formatTimeForDb(item.end_time),
        location_name: item.title,
        location_lat: item.location_lat || lat,
        location_lng: item.location_lng || lng,
        google_place_id: item.google_place_id || null,
        estimated_cost: parseOptionalCost(item.estimated_cost),
        booking_url: itemBookingUrl,
        order_index: item.order_index,
        status: 'planned'
      });
    });

    if (finalItemsToInsert.length > 0) {
      const { error: insertError } = await client
        .from('itinerary_items')
        .insert(finalItemsToInsert);

      if (insertError) throw insertError;

      // Log partner booking events for applied alternative items
      for (const item of finalItemsToInsert) {
        if (item.google_place_id && item.google_place_id.startsWith('partner_')) {
          const partnerId = item.google_place_id.replace('partner_', '');
          await logPartnerEvent(partnerId, 'booking', tripId, req.user!.id, { item_type: item.item_type, disruption_applied: true });
        }
      }
    }

    return res.json({
      success: true,
      message: 'Itinerary adapted and applied successfully'
    });
  } catch (error: any) {
    console.error('Apply adaptation failed:', error);
    return res.status(500).json({ error: 'Failed to apply adapted itinerary', details: error.message });
  }
});

// 2.5 POST /api/trips/days/:dayId/items - Thêm hoạt động mới vào một ngày
router.post('/days/:dayId/items', requireAuth, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  const dayId = req.params.dayId;
  const { title, description, start_time, end_time, estimated_cost, status, item_type } = req.body;

  try {
    const { data: existingItems } = await client
      .from('itinerary_items')
      .select('order_index')
      .eq('day_id', dayId)
      .order('order_index', { ascending: false })
      .limit(1);

    const nextOrderIndex = (existingItems?.[0]?.order_index ?? -1) + 1;

    const { data: newItem, error } = await client
      .from('itinerary_items')
      .insert({
        day_id: dayId,
        title: title || 'Hoạt động mới',
        description: description || '',
        start_time: formatTimeForDb(start_time),
        end_time: formatTimeForDb(end_time),
        estimated_cost: parseOptionalCost(estimated_cost),
        status: status || 'planned',
        item_type: item_type || 'attraction',
        order_index: nextOrderIndex,
        location_name: title || 'Địa điểm'
      })
      .select()
      .single();

    if (error) throw error;
    return res.status(201).json(newItem);
  } catch (error: any) {
    console.error('[Add Item Route] Error:', error.message);
    return res.status(500).json({ error: 'Failed to add itinerary item', details: error.message });
  }
});

// 2.6 PUT /api/trips/days/:dayId/reorder-items - Cập nhật thứ tự các hoạt động trong ngày (kéo thả Google Maps)
router.put('/days/:dayId/reorder-items', requireAuth, async (req: any, res: Response) => {
  const dayId = req.params.dayId;
  const { item_ids, schedule } = req.body;

  if (!Array.isArray(item_ids)) {
    return res.status(400).json({ error: 'item_ids must be an array of item IDs' });
  }

  const DEFAULT_TIMES = [
    { start: '08:00:00', end: '09:30:00' },
    { start: '09:30:00', end: '11:00:00' },
    { start: '11:30:00', end: '13:00:00' },
    { start: '13:30:00', end: '15:30:00' },
    { start: '15:30:00', end: '17:30:00' },
    { start: '18:00:00', end: '19:30:00' },
    { start: '20:00:00', end: '21:30:00' },
    { start: '21:30:00', end: '23:00:00' },
  ];

  try {
    const user = req.user!;
    const isAdmin = Boolean(req.isAdmin === true || user.role === 'admin');

    // 1. Tải bản ghi ngày hành trình để lấy trip_id có thẩm quyền
    const { data: dayRecord, error: dayErr } = await supabaseAdmin
      .from('itinerary_days')
      .select('trip_id')
      .eq('id', dayId)
      .maybeSingle();

    if (dayErr || !dayRecord) {
      return res.status(404).json({ error: 'Itinerary day not found' });
    }

    // 2. Xác thực quyền truy cập chuyến đi
    const access = await verifyTripAccess(dayRecord.trip_id, user.id, isAdmin);
    if (!access.trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }
    if (!access.hasAccess) {
      return res.status(403).json({ error: 'Bạn không có quyền truy cập chuyến đi này' });
    }

    // 3. Phân quyền canEdit (chỉ owner, admin, editor)
    const canEdit = access.isOwner || isAdmin || access.role === 'owner' || access.role === 'admin' || access.role === 'editor';
    if (!canEdit) {
      return res.status(403).json({ error: 'Bạn không có quyền sắp xếp lại lịch trình của chuyến đi này' });
    }

    // 4. Kiểm tra chuyến đi Pro
    const isTripPro = isTripProEntitled(access.trip);
    if (!isTripPro && !isAdmin) {
      return res.status(403).json({
        error: 'Tính năng sắp xếp lịch trình chỉ dành cho chuyến đi Pro',
        requires_upgrade: true,
        requires_premium: true
      });
    }

    const client = req.token ? getSupabaseUserClient(req.token) : supabaseAdmin;
    const { data: existingItems } = await client
      .from('itinerary_items')
      .select('id, start_time, end_time')
      .eq('day_id', dayId);
    const existingMap = new Map((existingItems || []).map((it: any) => [it.id, it]));

    const updatePromises = item_ids.map((itemId: string, index: number) => {
      const explicit = Array.isArray(schedule) ? schedule.find((s: any) => s.id === itemId) : null;
      const existing = existingMap.get(itemId);
      const updateData: any = { order_index: index + 1 };
      if (explicit?.start_time) {
        updateData.start_time = formatTimeForDb(explicit.start_time);
        updateData.end_time = formatTimeForDb(explicit.end_time) || null;
      } else if (existing?.start_time) {
        updateData.start_time = existing.start_time;
        updateData.end_time = existing.end_time;
      } else if (index < DEFAULT_TIMES.length) {
        updateData.start_time = DEFAULT_TIMES[index].start;
        updateData.end_time = DEFAULT_TIMES[index].end;
      }
      return client
        .from('itinerary_items')
        .update(updateData)
        .eq('id', itemId)
        .eq('day_id', dayId);
    });

    const results = await Promise.all(updatePromises);
    const hasError = results.find(r => r.error);
    if (hasError?.error) throw hasError.error;

    const { data: updatedItems, error: fetchErr } = await client
      .from('itinerary_items')
      .select('*')
      .eq('day_id', dayId)
      .order('order_index', { ascending: true });

    if (fetchErr) throw fetchErr;

    return res.json({
      success: true,
      message: 'Items reordered successfully with updated schedule',
      items: updatedItems || []
    });
  } catch (error: any) {
    console.error('[Reorder Items Route] Error:', error.message);
    return res.status(500).json({ error: 'Failed to reorder itinerary items', details: error.message });
  }
});

router.put('/:id/calendar-days/:dayNumber', requireAuth, async (req: any, res: Response) => {
  const { id, dayNumber } = req.params;
  const day = Number(dayNumber);
  if (!Number.isSafeInteger(day) || day < 1 || day > 2147483647) {
    return res.status(400).json({ error: 'Số ngày không hợp lệ.' });
  }

  try {
    const user = req.user!;
    const isAdmin = Boolean(req.isAdmin || user.role === UserRole.ADMIN);
    const { data: saved, error } = await supabaseAdmin.rpc('append_trip_calendar_day', {
      p_trip_id: id, p_actor_id: user.id, p_is_admin: isAdmin, p_day: day,
    });
    if (error?.message === 'CALENDAR_FORBIDDEN') return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa lịch trình.' });
    if (error) throw error;
    if (!saved) return res.status(409).json({ error: 'Lịch trình vừa thay đổi. Hãy tải lại và thử lại.' });

    await broadcastRealtime('trip:' + id, 'calendar_saved', { trip_id: id });
    return res.json({ success: true });
  } catch (err: any) {
    console.error('[Calendar Day] Save failed:', err.message);
    return res.status(500).json({ error: 'Chưa thêm được ngày vào chuyến đi.' });
  }
});

router.delete('/:id/calendar-days/:dayId', requireAuth, async (req: any, res: Response) => {
  const { id, dayId } = req.params;
  const returnToCart = req.body?.returnToCart;
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(dayId) || typeof returnToCart !== 'boolean') {
    return res.status(400).json({ error: 'Ngày hoặc lựa chọn xử lý hoạt động không hợp lệ.' });
  }

  try {
    const user = req.user!;
    const isAdmin = Boolean(req.isAdmin || user.role === UserRole.ADMIN);
    const { data: saved, error } = await supabaseAdmin.rpc('delete_trip_calendar_day', {
      p_trip_id: id, p_actor_id: user.id, p_is_admin: isAdmin, p_day_id: dayId, p_return_to_cart: returnToCart,
    });
    if (error?.message === 'CALENDAR_FORBIDDEN') return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa lịch trình.' });
    if (error) throw error;
    if (!saved) return res.status(409).json({ error: 'Ngày này đã bị xóa hoặc là ngày cuối cùng của chuyến đi.' });

    await broadcastRealtime('trip:' + id, 'calendar_saved', { trip_id: id });
    return res.json({ success: true });
  } catch (err: any) {
    console.error('[Calendar Day] Delete failed:', err.message);
    return res.status(500).json({ error: 'Chưa xóa được ngày khỏi chuyến đi.' });
  }
});

router.patch('/:id/calendar-item', requireAuth, async (req: any, res: Response) => {
  const tripId = req.params.id;
  const delta = asObject(req.body);
  const isAssignment = delta.type === 'assign_standby';
  const isScheduled = isAssignment || delta.type === 'move_event';
  const event = isAssignment ? asObject(delta.event) : delta;
  const standby = asObject(delta.standbyItem);
  const id = isAssignment ? event.id : delta.type === 'add_standby' ? standby.id : delta.eventId;
  if (!['assign_standby', 'move_event', 'return_standby', 'delete_event', 'add_standby'].includes(delta.type)
    || typeof id !== 'string' || !id || id.length > 256) {
    return res.status(400).json({ error: 'Thay đổi lịch trình không hợp lệ.' });
  }
  const { dayNumber, startHour, startMinute, durationMinutes } = event;
  const start = startHour * 60 + startMinute;
  if (isScheduled && (![dayNumber, startHour, startMinute, durationMinutes].every(Number.isInteger)
    || dayNumber < 1 || startHour < 0 || startHour > 23 || startMinute < 0 || startMinute > 59
    || durationMinutes < 1 || start + durationMinutes > 1440)) {
    return res.status(400).json({ error: 'Giờ hoặc thời lượng hoạt động không hợp lệ.' });
  }
  if ((isAssignment && (typeof event.title !== 'string' || !event.title.trim() || event.title.length > 300))
      || (['return_standby', 'add_standby'].includes(delta.type) && (typeof standby.id !== 'string' || typeof standby.name !== 'string'))) {
    return res.status(400).json({ error: 'Thông tin hoạt động không hợp lệ.' });
  }

  try {
    const user = req.user!;
    const isAdmin = Boolean(req.isAdmin || user.role === UserRole.ADMIN);
    const access = await verifyTripAccess(tripId, user.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Không tìm thấy chuyến đi.' });
    if (!access.hasAccess || !['owner', 'admin', 'editor'].includes(access.role ?? '') || (delta.type !== 'delete_event' && !isAdmin && !isTripProEntitled(access.trip))) {
      return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa lịch trình.' });
    }

    const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
    const hash = crypto.createHash('sha256').update(tripId + ':' + id).digest('hex');
    const itemId = uuid.test(id) ? id : [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
    const itemArgs = { p_trip_id: tripId, p_actor_id: user.id, p_is_admin: isAdmin, p_item_id: itemId };
    const { data: saved, error } = delta.type === 'delete_event'
      ? await supabaseAdmin.rpc('delete_trip_calendar_activity', itemArgs)
      : await supabaseAdmin.rpc('apply_trip_calendar_item', {
        ...itemArgs, p_action: delta.type,
        p_day: isScheduled ? dayNumber : null, p_start: isScheduled ? start : null,
        p_end: isScheduled ? start + durationMinutes : null,
        p_event: isAssignment ? event : null, p_standby: ['return_standby', 'add_standby'].includes(delta.type) ? standby : null,
      });
    if (error?.message === 'CALENDAR_FORBIDDEN') return res.status(403).json({ error: 'Bạn không còn quyền chỉnh sửa lịch trình.' });
    if (error) throw error;
    if (!saved) return res.status(409).json({ error: 'Ngày hoặc hoạt động vừa thay đổi. Hãy kiểm tra lịch và thử lại.' });

    await broadcastRealtime('trip:' + tripId, 'calendar_saved', { trip_id: tripId });
    return res.json({ success: true, itemId });
  } catch (err: any) {
    console.error('[Calendar Item] Save failed:', err.message);
    return res.status(500).json({ error: 'Chưa lưu được thay đổi lịch trình.' });
  }
});

// 2.7 PUT /api/trips/:id/sync-calendar - Lưu toàn bộ lịch trình Calendar kéo thả
router.put('/:id/sync-calendar', requireAuth, async (req: any, res: Response) => {
  const tripId = req.params.id;
  const { events } = req.body;

  if (!Array.isArray(events)) {
    return res.status(400).json({ error: 'events must be an array' });
  }

  try {
    const user = req.user!;
    const isAdmin = Boolean(req.isAdmin === true || user.role === 'admin');

    // 1. Xác thực quyền truy cập chuyến đi
    const access = await verifyTripAccess(tripId, user.id, isAdmin);
    if (!access.trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }
    if (!access.hasAccess) {
      return res.status(403).json({ error: 'Bạn không có quyền truy cập chuyến đi này' });
    }

    // 2. Phân quyền canEdit (chỉ owner, admin, editor)
    const canEdit = access.isOwner || isAdmin || access.role === 'owner' || access.role === 'admin' || access.role === 'editor';
    if (!canEdit) {
      return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa lịch trình của chuyến đi này' });
    }

    // 3. Kiểm tra chuyến đi Pro
    const isTripPro = isTripProEntitled(access.trip);
    if (!isTripPro && !isAdmin) {
      return res.status(403).json({
        error: 'Tính năng đồng bộ lịch trình chỉ dành cho chuyến đi Pro',
        requires_upgrade: true,
        requires_premium: true
      });
    }

    const client = req.token ? getSupabaseUserClient(req.token) : supabaseAdmin;
    // 4. Lấy danh sách các ngày của trip
    const { data: days, error: daysErr } = await client
      .from('itinerary_days')
      .select('id, day_number')
      .eq('trip_id', tripId)
      .order('day_number', { ascending: true });

    if (daysErr) throw daysErr;

    const dayMap = new Map<number, string>();
    const dayIds: string[] = [];
    days?.forEach((d: any) => {
      dayMap.set(Number(d.day_number), d.id);
      dayIds.push(d.id);
    });

    // 2. Lấy toàn bộ existingItems trong itinerary_items thuộc các ngày của trip
    let existingItems: any[] = [];
    if (dayIds.length > 0) {
      const { data: items, error: itemsErr } = await client
        .from('itinerary_items')
        .select('id, day_id, google_place_id')
        .in('day_id', dayIds);

      if (itemsErr) throw itemsErr;
      existingItems = items || [];
    }

    const existingItemMap = new Map<string, any>();
    existingItems.forEach((item: any) => {
      existingItemMap.set(item.id, item);
    });

    // 3. Phân loại an toàn:
    // a) removedItemIds: Những item trong existingItems mà không khớp cả id lẫn google_place_id
    const incomingEventIds = new Set(events.map((ev: any) => ev.id).filter(Boolean));
    const incomingPlaceIds = new Set(events.map((ev: any) => ev.placeId || ev.google_place_id).filter(Boolean));
    const removedItemIds = existingItems
      .filter((item: any) => !incomingEventIds.has(item.id) && (!item.google_place_id || !incomingPlaceIds.has(item.google_place_id)))
      .map((item: any) => item.id);

    if (removedItemIds.length > 0) {
      const { error: deleteErr } = await client.from('itinerary_items').delete().in('id', removedItemIds);
      if (deleteErr) throw deleteErr;
    }

    // b) existingEvents & c) newEvents:
    const updateOrInsertPromises = events.map(async (ev: any, index: number) => {
      const dayId = dayMap.get(Number(ev.dayNumber));
      if (!dayId) return null;

      const startH = Number(ev.startHour ?? 8);
      const startM = Number(ev.startMinute) || 0;
      const dur = Number(ev.durationMinutes) || 90;
      const endTotalM = Math.min(24 * 60, startH * 60 + startM + dur);
      const endH = Math.floor(endTotalM / 60);
      const endM = endTotalM % 60;

      const startTimeStr = `${String(startH).padStart(2, '0')}:${String(startM).padStart(2, '0')}:00`;
      const endTimeStr = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}:00`;

      const existingMatch = (ev.id && existingItemMap.get(ev.id)) ||
        (ev.placeId && existingItems.find((it: any) => it.google_place_id === ev.placeId));

      if (existingMatch) {
        return client
          .from('itinerary_items')
          .update({
            day_id: dayId,
            start_time: startTimeStr,
            end_time: endTimeStr,
            order_index: index + 1,
            estimated_cost: parseOptionalCost(ev.cost, false),
          })
          .eq('id', existingMatch.id);
      } else {
        return client
          .from('itinerary_items')
          .insert({
            day_id: dayId,
            item_type: ev.category || 'attraction',
            title: ev.title || 'Địa điểm',
            description: ev.notes || '',
            start_time: startTimeStr,
            end_time: endTimeStr,
            order_index: index + 1,
            estimated_cost: parseOptionalCost(ev.cost, false),
            location_name: ev.address || ev.title || 'Địa điểm',
            location_lat: ev.lat || null,
            location_lng: ev.lng || null,
            google_place_id: ev.placeId || null,
            status: 'planned'
          });
      }
    });

    const writeResults = await Promise.all(updateOrInsertPromises);
    const failedWrite = writeResults.find(result => result?.error);
    if (failedWrite?.error) throw failedWrite.error;

    const { error: touchErr } = await client
      .from('trips')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', tripId);
    if (touchErr) throw touchErr;

    return res.json({ success: true, message: 'Lịch trình Calendar đã được đồng bộ thành công' });
  } catch (error: any) {
    console.error('[Sync Calendar Route] Error:', error.message);
    return res.status(500).json({ error: 'Failed to sync calendar', details: error.message });
  }
});

// 3. PUT /api/trips/items/:itemId - Sửa hoạt động thủ công (Sửa tay)
router.put('/items/:itemId', requireAuth, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  const itemId = req.params.itemId;
  const { title, description, start_time, end_time, estimated_cost, status, item_type } = req.body;

  try {
    const updateData: any = {};
    if (title !== undefined) updateData.title = title;
    if (description !== undefined) updateData.description = description;
    if (start_time !== undefined) updateData.start_time = formatTimeForDb(start_time);
    if (end_time !== undefined) updateData.end_time = formatTimeForDb(end_time);
    if (estimated_cost !== undefined) updateData.estimated_cost = parseOptionalCost(estimated_cost);
    if (status !== undefined) updateData.status = status;
    if (item_type !== undefined) updateData.item_type = item_type;

    const { data: updatedItem, error } = await client
      .from('itinerary_items')
      .update(updateData)
      .eq('id', itemId)
      .select()
      .single();

    if (error) throw error;
    return res.json(updatedItem);
  } catch (error: any) {
    console.error('[Update Item Route] Error:', error.message);
    return res.status(500).json({ error: 'Failed to update itinerary item', details: error.message });
  }
});

// 4. DELETE /api/trips/items/:itemId - Xóa hoạt động thủ công
router.delete('/items/:itemId', requireAuth, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  const itemId = req.params.itemId;

  try {
    const { error } = await client
      .from('itinerary_items')
      .delete()
      .eq('id', itemId);

    if (error) throw error;
    return res.json({ success: true, message: 'Item deleted successfully' });
  } catch (error: any) {
    console.error('[Delete Item Route] Error:', error.message);
    return res.status(500).json({ error: 'Failed to delete itinerary item', details: error.message });
  }
});

// 5. POST /api/trips/items/:itemId/ai-replace - AI gợi ý thay thế một hoạt động cụ thể
router.post('/items/:itemId/ai-replace', requireAuth, async (req: any, res: Response) => {
  const client = getSupabaseUserClient(req.token!);
  const itemId = req.params.itemId;
  const { user_requirement } = req.body;

  try {
    // A. Lấy thông tin hoạt động gốc
    const { data: item, error: itemError } = await client
      .from('itinerary_items')
      .select('*')
      .eq('id', itemId)
      .single();

    if (itemError || !item) {
      return res.status(404).json({ error: 'Itinerary item not found' });
    }

    // B. Lấy thông tin ngày và chuyến đi
    const { data: day, error: dayError } = await client
      .from('itinerary_days')
      .select('*')
      .eq('id', item.day_id)
      .single();

    if (dayError || !day) {
      return res.status(404).json({ error: 'Itinerary day not found' });
    }

    const { data: trip, error: tripError } = await client
      .from('trips')
      .select('*')
      .eq('id', day.trip_id)
      .single();

    if (tripError || !trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    // C. Tìm địa điểm gợi ý theo địa danh
    const { lat, lng } = getCityCoordinates(trip.destination_city);
    
    // Tùy thuộc vào loại hoạt động gốc hoặc yêu cầu đặc thù để tìm kiếm địa điểm phù hợp
    let searchQuery = 'địa điểm tham quan';
    let category: 'accommodation' | 'dining' | 'attraction' | 'rental' = 'attraction';

    if (item.item_type === 'accommodation') {
      searchQuery = 'khách sạn';
      category = 'accommodation';
    } else if (item.item_type === 'dining') {
      searchQuery = 'quán ăn ngon đặc sản';
      category = 'dining';
    } else if (item.item_type === 'rental') {
      searchQuery = 'thuê xe máy';
      category = 'rental';
    } else {
      searchQuery = 'địa điểm du lịch';
      category = 'attraction';
    }

    // Nếu người dùng có yêu cầu cụ thể, bổ sung vào từ khóa tìm kiếm
    let customDiningResults: PlaceCandidate[] = [];
    if (user_requirement) {
      customDiningResults = await searchPlaces(user_requirement, category, lat, lng);
      
      // If no result found for the specific requirement, create a dynamic fallback
      if (customDiningResults.length === 0) {
        const cleanName = user_requirement.trim().replace(/^\w/, (c) => c.toUpperCase());
        const candidateName = cleanName.toLowerCase().includes('quán') || cleanName.toLowerCase().includes('nhà hàng') || cleanName.toLowerCase().includes('khu') || cleanName.toLowerCase().includes('khách sạn')
          ? cleanName
          : (category === 'dining' ? `Quán ${cleanName}` : (category === 'attraction' ? `Khu du lịch ${cleanName}` : cleanName));
          
        customDiningResults.push({
          google_place_id: `dynamic-replace-${category}-${trip.destination_city.replace(/\s+/g, '-')}-${Date.now()}`,
          name: candidateName,
          category,
          lat: lat + (Math.random() - 0.5) * 0.02,
          lng: lng + (Math.random() - 0.5) * 0.02,
          rating: parseFloat((4.4 + Math.random() * 0.5).toFixed(1)),
          price_level: 1,
          address: `Địa điểm ${cleanName} tại ${trip.destination_city}`
        });
      }
    }

    if (user_requirement) {
      searchQuery = `${user_requirement} ${searchQuery}`;
    }

    const searchPlacesResults = await searchPlaces(searchQuery, category, lat, lng);

    // Fetch relevant partners and merge them (CHỈ KHI chuyến đi là Pro - Cách ly Pro/Free)
    const tripIsPro = Boolean(trip.preferences?.is_ai_pro || trip.preferences?.ai_tier === 'pro');
    let relevantPartners: any[] = [];
    if (tripIsPro) {
      relevantPartners = await getRelevantPartners(
        trip.destination_city,
        lat,
        lng,
        trip.preferences || {},
        parseFloat(trip.budget_total) || 0,
        trip.start_date,
        trip.end_date,
        parseInt(trip.traveler_count || '1')
      );
    }
    const partnerCandidates = tripIsPro ? convertPartnersToPlaceCandidates(relevantPartners) : [];
    const categoryPartners = partnerCandidates.filter(p => p.category === category);

    const candidatePlaces = deduplicatePlaces([...categoryPartners, ...customDiningResults, ...searchPlacesResults]);

    // D. Gọi AI để tạo 3 phương án thay thế
    const alternatives = await generateAlternatives(trip, item, user_requirement, candidatePlaces);

    return res.json({
      success: true,
      alternatives
    });
  } catch (error: any) {
    console.error('[AI Replace Item Route] Error:', error.message);
    return res.status(500).json({ error: 'Failed to generate AI replacement alternatives', details: error.message });
  }
});

// POST /api/trips/:id/cart - Bulk save cart items to trip_cart_items table
router.post('/:id/cart', requireAuth, async (req: any, res: Response) => {
  const { id } = req.params;
  const { items } = req.body;

  if (!Array.isArray(items)) {
    return res.status(400).json({ error: 'items must be an array' });
  }

  try {
    const user = req.user!;
    const isAdmin = Boolean(req.isAdmin === true || user.role === 'admin');

    // 1. Phân quyền: chủ sở hữu, cộng tác viên hoặc admin
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip) {
      return res.status(404).json({ error: 'Trip not found' });
    }
    if (!access.hasAccess) {
      return res.status(403).json({ error: 'Bạn không có quyền truy cập chuyến đi này' });
    }

    const canEdit = access.isOwner || isAdmin || access.role === 'owner' || access.role === 'admin' || access.role === 'editor';
    if (!canEdit) {
      return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa giỏ hàng của chuyến đi này' });
    }

    const trip = access.trip;
    // Server-derived trip entitlement, ngăn chặn forged body bypass
    const isTripPro = isTripProEntitled(trip);
    if (!isTripPro && !isAdmin) {
      return res.status(403).json({
        error: 'Tính năng giỏ hàng chỉ dành cho chuyến đi Pro',
        requires_upgrade: true,
        requires_premium: true
      });
    }

    // 2. Chuyến Pro: chỉ cho phép đối tác xác thực hợp lệ theo thành phố/bán kính
    let eligiblePartnerIds = new Set<string>();
    if (isTripPro) {
      const eligiblePartners = await getEligiblePartnersForTrip(trip);
      eligiblePartnerIds = new Set(eligiblePartners.map((p: any) => String(p.id)));
    }

    // 3. Map items: Chuyến Free partner_id = null; Chuyến Pro chỉ nhận ID hợp lệ nằm trong eligiblePartnerIds
    const payload = items.map((item: any) => {
      const rawPid = item.partner_id || item.place_id || item.id || null;
      let cleanPid: string | null = null;
      if (isTripPro && rawPid) {
        const idStr = String(rawPid).replace('partner_', '');
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        if (uuidRegex.test(idStr) && eligiblePartnerIds.has(idStr)) {
          cleanPid = idStr;
        }
      }
      return {
        trip_id: id,
        partner_id: cleanPid,
        custom_cost: parseOptionalCost(item.custom_cost, false),
        pricing_option: item.pricing_option === 'manual' ? 'manual' : 'auto',
        notes: item.notes || item.name || '',
      };
    });

    if (payload.length > 0) {
      const { data, error } = await supabaseAdmin
        .from('trip_cart_items')
        .upsert(payload);

      if (error) throw error;
    }

    return res.json({ success: true, count: items.length });
  } catch (err: any) {
    console.error('[Trips Cart API] Error:', err.message);
    return res.status(500).json({ error: 'Failed to save cart items', details: err.message });
  }
});

// Helper interfaces and functions for expense tracking and shared cart
export interface ExpenseLogItem {
  id: string;
  user_id: string;
  place_id?: string | null;
  place_name: string;
  category: 'dining' | 'cafe' | 'hotel' | 'attraction' | 'other' | string;
  amount: number;
  note?: string;
  day_number: number;
  created_at: string;
  updated_at?: string;
}

export interface ActualExpenses {
  dining: number;
  cafe: number;
  hotel: number;
  attraction: number;
  other: number;
  total: number;
}

export function normalizeExpenseCategory(cat?: string): string {
  const c = String(cat || '').toLowerCase().trim();
  if (['dining', 'cafe', 'hotel', 'attraction', 'other'].includes(c)) return c;
  if (c === 'food' || c === 'restaurant') return 'dining';
  if (c === 'entertainment') return 'attraction';
  if (c === 'accommodation' || c === 'homestay' || c === 'resort') return 'hotel';
  return 'other';
}

export function calculateActualExpenses(logs: ExpenseLogItem[]): ActualExpenses {
  const result: ActualExpenses = {
    dining: 0,
    cafe: 0,
    hotel: 0,
    attraction: 0,
    other: 0,
    total: 0
  };

  for (const log of logs) {
    const amount = Number(log.amount) || 0;
    const cat = normalizeExpenseCategory(log.category);
    if (cat === 'dining') result.dining += amount;
    else if (cat === 'cafe') result.cafe += amount;
    else if (cat === 'hotel') result.hotel += amount;
    else if (cat === 'attraction') result.attraction += amount;
    else result.other += amount;
    result.total += amount;
  }

  return result;
}

export function buildTripChatBudget(
  budgetTotal: unknown,
  budgetBreakdown: { expense_logs?: unknown } | null | undefined,
  items?: { estimated_cost?: number | null }[],
) {
  const budget = Number(budgetTotal);
  const planned = Number.isFinite(budget) && budget > 0 ? budget : null;
  const logs: ExpenseLogItem[] = Array.isArray(budgetBreakdown?.expense_logs) ? budgetBreakdown.expense_logs : [];
  const { total: actualSpent, ...actualByCategory } = calculateActualExpenses(logs);
  const actualByDay: Record<number, number> = {};
  for (const log of logs) {
    const day = Number(log.day_number);
    if (!Number.isInteger(day) || day < 1) continue;
    actualByDay[day] = (actualByDay[day] ?? 0) + (Number(log.amount) || 0);
  }
  return {
    planned,
    actualSpent,
    remainingAfterActual: planned === null ? null : planned - actualSpent,
    recordedExpenseCount: logs.length,
    actualByCategory,
    actualByDay,
    knownEstimate: items?.reduce((sum, item) => sum + (Number(item.estimated_cost) || 0), 0) ?? null,
    missingEstimates: items?.filter(item => item.estimated_cost == null).length ?? null,
  };
}

export function sanitizeBudgetBreakdown(raw: any, logs: ExpenseLogItem[]) {
  const base = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const actual = calculateActualExpenses(logs);
  return {
    cafe: Number(base.cafe) || 0,
    entertainment: Number(base.entertainment) || 0,
    food: Number(base.food) || 0,
    hotel: Number(base.hotel) || 0,
    transport: Number(base.transport) || 0,
    ...base,
    expense_logs: logs,
    actual_expenses: actual
  };
}

export async function verifyTripAccess(tripId: string, userId: string, isAdmin = false) {
  const { data: trip, error: tripErr } = await supabaseAdmin
    .from('trips')
    .select('id, user_id, destination_city, destination_province, destination_lat, destination_lng, preferences, budget_breakdown, updated_at, status')
    .eq('id', tripId)
    .maybeSingle();

  if (tripErr) throw tripErr;
  if (!trip) {
    return { trip: null, isOwner: false, isCollaborator: false, role: null, hasAccess: false, error: 'Trip not found' };
  }

  const isOwner = trip.user_id === userId;
  if (isOwner || isAdmin) {
    return { trip, isOwner, isCollaborator: false, role: isOwner ? 'owner' : 'admin', hasAccess: true, error: null };
  }

  const { data: collab } = await supabaseAdmin
    .from('trip_collaborators')
    .select('id, role')
    .eq('trip_id', tripId)
    .eq('user_id', userId)
    .maybeSingle();

  const isCollaborator = !!collab;
  const role = collab?.role || null;
  return {
    trip,
    isOwner: false,
    isCollaborator,
    role,
    hasAccess: isCollaborator,
    error: isCollaborator ? null : 'Access denied'
  };
}

// Helper broadcast realtime cho chi tiêu và đồng bộ chuyến đi (gộp về kênh trip:${tripId})
export async function broadcastExpenseChange(
  tripId: string,
  action: 'add' | 'edit' | 'delete' | 'clear',
  log?: ExpenseLogItem | null,
  logId?: string,
) {
  const topic = `trip:${tripId}`;
  await Promise.all([
    broadcastRealtime(topic, 'expenses_updated', {
      action,
      log: log || null,
      logId: logId || '',
    }),
    broadcastRealtime(topic, 'trip_updated', {
      tripId,
      action: `expense_${action}`,
      log: log || null,
      logId: logId || '',
      timestamp: Date.now(),
    }),
  ]);
}

const plannedBudgetFields = ['total', 'dining', 'cafe', 'hotel', 'attraction', 'other'];

export function mergeDailyPlannedBudget(raw: unknown, day: number, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const amounts = asObject(input);
  if (Object.entries(amounts).some(([key, value]) =>
    !plannedBudgetFields.includes(key) || !Number.isSafeInteger(value) || value < 0,
  )) return null;

  const base = asObject(raw);
  const plannedByDay = { ...asObject(base.planned_by_day) };
  if (Object.keys(amounts).length) plannedByDay[day] = amounts;
  else delete plannedByDay[day];
  return { ...base, planned_by_day: plannedByDay };
}

router.put('/:id/planned-budget/:dayNumber', requireAuth, async (req: any, res: Response) => {
  const { id, dayNumber } = req.params;
  const day = Number(dayNumber);
  const amounts = req.body;
  if (!Number.isSafeInteger(day) || day < 1 || day > 2147483647 || !mergeDailyPlannedBudget(null, day, amounts)) {
    return res.status(400).json({ error: 'Ngân sách dự định phải là số tiền VND nguyên, từ 0 trở lên.' });
  }

  try {
    const user = req.user!;
    const isAdmin = Boolean(req.isAdmin || user.role === UserRole.ADMIN);
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Không tìm thấy chuyến đi.' });
    if (!access.isOwner && !isAdmin) return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa ngân sách.' });

    const { data: tripDay, error } = await supabaseAdmin.from('itinerary_days').select('id')
      .eq('trip_id', id).eq('day_number', day).maybeSingle();
    if (error) throw error;
    if (!tripDay) return res.status(404).json({ error: 'Ngày này chưa có trong lịch trình.' });

    const saved = await updateTripOptimistic(id, 'budget_breakdown', (trip) => ({
      patch: { budget_breakdown: mergeDailyPlannedBudget(trip.budget_breakdown, day, amounts) },
    }), { initialTrip: access.trip });
    if (!saved.ok) return res.status(409).json({ error: 'Ngân sách vừa thay đổi. Hãy thử lưu lại.' });

    await broadcastRealtime('trip:' + id, 'trip_updated', { tripId: id, action: 'planned_budget_updated' });
    return res.json({ success: true });
  } catch (err: any) {
    console.error('[Planned Budget] Save failed:', err.message);
    return res.status(500).json({ error: 'Chưa lưu được ngân sách dự định.' });
  }
});

function readExpenseLogs(breakdown: any): ExpenseLogItem[] {
  return Array.isArray(breakdown?.expense_logs) ? breakdown.expense_logs : [];
}

function updateTripExpenseLogs(
  id: string,
  initialTrip: any,
  updateLogs: (logs: ExpenseLogItem[]) => ExpenseLogItem[],
) {
  return updateTripOptimistic(id, 'budget_breakdown', (trip) => {
    const result = sanitizeBudgetBreakdown(trip.budget_breakdown, updateLogs(readExpenseLogs(trip.budget_breakdown)));
    return { patch: { budget_breakdown: result }, result };
  }, { initialTrip });
}

// GET /api/trips/:id/expenses — lấy danh sách expense log của trip từ budget_breakdown
router.get('/:id/expenses', requireAuth, async (req: any, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const isAdmin = req.isAdmin === true || user.role === 'admin';

  try {
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.hasAccess) return res.status(403).json({ error: 'Bạn không có quyền truy cập chuyến đi này' });

    return res.json(readExpenseLogs(access.trip.budget_breakdown));
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// POST /api/trips/:id/expenses — thêm expense log vào budget_breakdown
router.post('/:id/expenses', requireAuth, async (req: any, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const isAdmin = req.isAdmin === true || user.role === 'admin';
  const { id: clientLogId, place_name, category, amount, note, day_number, place_id } = req.body;

  try {
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Chỉ chủ phòng chuyến đi mới có quyền thêm/sửa/xóa chi tiêu' });
    }

    const newLog: ExpenseLogItem = {
      id: (clientLogId && typeof clientLogId === 'string' && clientLogId.startsWith('log-'))
        ? clientLogId
        : `log-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      user_id: user.id,
      place_id: place_id || null,
      place_name: place_name || 'Chi phí khác',
      category: normalizeExpenseCategory(category),
      amount: Math.max(0, Number(amount) || 0),
      note: note || '',
      day_number: Math.max(1, Number(day_number) || 1),
      created_at: new Date().toISOString()
    };

    const saved = await updateTripExpenseLogs(id, access.trip, (logs) =>
      logs.some(log => log.id === newLog.id) ? logs : [newLog, ...logs],
    );
    if (!saved.ok) return res.status(409).json({ error: 'Chi tiêu vừa thay đổi. Hãy thử lại.' });
    const existing = readExpenseLogs(saved.trip.budget_breakdown).find(log => log.id === newLog.id);
    if (existing) return res.status(200).json(existing);

    await logActivity(id, user.id, 'add_item', newLog.place_name, newLog.id, {
      amount: newLog.amount,
      category: newLog.category,
      type: 'expense'
    });

    await broadcastExpenseChange(id, 'add', newLog, newLog.id);

    return res.status(201).json(newLog);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// PUT /api/trips/:id/expenses/:logId — cập nhật expense log trong budget_breakdown
router.put('/:id/expenses/:logId', requireAuth, async (req: any, res: Response) => {
  const { id, logId } = req.params;
  const user = req.user!;
  const isAdmin = req.isAdmin === true || user.role === 'admin';
  const { place_name, category, amount, note, day_number, place_id } = req.body;

  try {
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Chỉ chủ phòng chuyến đi mới có quyền thêm/sửa/xóa chi tiêu' });
    }

    const saved = await updateTripExpenseLogs(id, access.trip, (logs) => logs.map((l) => l.id === logId ? {
      ...l,
      place_name: place_name !== undefined ? String(place_name) : l.place_name,
      category: category !== undefined ? normalizeExpenseCategory(category) : l.category,
      amount: amount !== undefined ? Math.max(0, Number(amount) || 0) : l.amount,
      note: note !== undefined ? String(note) : (l.note || ''),
      day_number: day_number === undefined || (day_number === 0 && l.day_number === 0)
        ? l.day_number : Math.max(1, Number(day_number) || 1),
      place_id: place_id !== undefined ? (place_id || null) : (l.place_id || null),
      updated_at: new Date().toISOString()
    } : l));
    if (!saved.ok || !saved.result) return res.status(409).json({ error: 'Chi tiêu vừa thay đổi. Hãy thử lại.' });
    const updatedLog = readExpenseLogs(saved.result).find(log => log.id === logId);
    if (!updatedLog) return res.status(404).json({ error: 'Expense log not found' });

    await logActivity(id, user.id, 'edit_item', updatedLog.place_name, updatedLog.id, {
      amount: updatedLog.amount,
      category: updatedLog.category,
      type: 'expense'
    });

    await broadcastExpenseChange(id, 'edit', updatedLog, logId);

    return res.json(updatedLog);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// DELETE /api/trips/:id/expenses — xóa toàn bộ nhật ký chi tiêu trong budget_breakdown
router.delete('/:id/expenses', requireAuth, async (req: any, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const isAdmin = req.isAdmin === true || user.role === 'admin';

  try {
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Chỉ chủ phòng chuyến đi mới có quyền thêm/sửa/xóa chi tiêu' });
    }

    const saved = await updateTripExpenseLogs(id, access.trip, () => []);
    if (!saved.ok) return res.status(409).json({ error: 'Chi tiêu vừa thay đổi. Hãy thử lại.' });
    await broadcastExpenseChange(id, 'clear');

    return res.json({ success: true, message: 'Đã xóa toàn bộ nhật ký chi tiêu' });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// DELETE /api/trips/:id/expenses/:logId — xóa expense log khỏi budget_breakdown
router.delete('/:id/expenses/:logId', requireAuth, async (req: any, res: Response) => {
  const { id, logId } = req.params;
  const user = req.user!;
  const isAdmin = req.isAdmin === true || user.role === 'admin';

  try {
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Chỉ chủ phòng chuyến đi mới có quyền thêm/sửa/xóa chi tiêu' });
    }

    const saved = await updateTripExpenseLogs(id, access.trip, (logs) => logs.filter(log => log.id !== logId));
    if (!saved.ok) return res.status(409).json({ error: 'Chi tiêu vừa thay đổi. Hãy thử lại.' });
    const targetLog = readExpenseLogs(saved.trip.budget_breakdown).find(log => log.id === logId);
    if (!targetLog) return res.json({ success: true });

    await logActivity(id, user.id, 'delete_item', targetLog.place_name, targetLog.id, {
      amount: targetLog.amount,
      category: targetLog.category,
      type: 'expense'
    });

    await broadcastExpenseChange(id, 'delete', targetLog, logId);

    return res.json({ success: true, message: 'Expense log deleted' });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

export function getCartItemKeys(item: any): string[] {
  const keys: string[] = [];
  if (item?.place?.id) keys.push(String(item.place.id));
  if (item?.id) keys.push(String(item.id));
  if (item?.google_place_id) keys.push(String(item.google_place_id));
  if (item?.place_id) keys.push(String(item.place_id));
  const name = item?.place?.name || item?.name || item?.title;
  if (name && typeof name === 'string') {
    const norm = name.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]/g, '');
    if (norm) keys.push(`name_${norm}`);
  }
  return keys;
}

// Chuẩn hoá 1 item giỏ hàng (id ổn định, người thêm, thời điểm) — dùng chung cho legacy & op
function normalizeCartItem(item: any, idx: number, userId: string, now: number): any {
  const placeName = item.place?.name || item.name || item.title || '';
  const category = item.place?.category || item.category || 'attraction';
  const deterministicFallbackId = placeName ? generateDeterministicPlaceId('', category, placeName, idx) : `cart_item_${idx}`;
  return {
    ...item,
    id: item.id || item.google_place_id || item.place_id || deterministicFallbackId,
    added_by: item.added_by || userId,
    added_at: item.added_at || new Date(now).toISOString(),
    updated_at: item.updated_at || now
  };
}

export type SharedCartOp =
  | { type: 'add'; item: any }
  | { type: 'remove'; keys: string[] }
  | { type: 'clear' }
  | { type: 'update_items'; items: any[] };

// Kiểm tra op hợp lệ; trả về thông báo lỗi hoặc null
export function validateSharedCartOp(op: any): string | null {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return 'op không hợp lệ';
  switch (op.type) {
    case 'add':
      if (!op.item || typeof op.item !== 'object' || Array.isArray(op.item)) return 'op add cần trường item';
      return null;
    case 'remove':
      if (!Array.isArray(op.keys) || op.keys.filter((k: any) => k !== null && k !== undefined && String(k) !== '').length === 0) return 'op remove cần mảng keys';
      return null;
    case 'clear':
      return null;
    case 'update_items':
      if (!Array.isArray(op.items)) return 'op update_items cần mảng items';
      return null;
    default:
      return 'op.type không được hỗ trợ';
  }
}

/**
 * Áp dụng 1 thao tác (op) lên giỏ hàng HIỆN TẠI trong DB — hàm thuần, không I/O.
 * - add: xoá tombstone theo key của item, upsert (thay item trùng bất kỳ key nào, giữ vị trí cũ)
 * - remove: đặt tombstone cho các key, xoá mọi item có chung key
 * - clear: tombstone toàn bộ key của các item hiện có, làm trống giỏ
 * - update_items: chỉ merge vào item đang tồn tại; không hồi sinh item đã xoá
 */
export function applySharedCartOp(
  currentCart: any[],
  tombstones: Record<string, number>,
  op: SharedCartOp,
  now: number,
  userId = ''
): { cart: any[]; tombstones: Record<string, number> } {
  const cart = Array.isArray(currentCart) ? [...currentCart] : [];
  const nextTombstones: Record<string, number> = { ...(tombstones || {}) };
  const sharesKey = (it: any, keys: string[]) => getCartItemKeys(it).some(k => keys.includes(k));

  switch (op.type) {
    case 'add': {
      const incomingKeys = getCartItemKeys(op.item);
      const firstMatchIdx = incomingKeys.length > 0 ? cart.findIndex(it => sharesKey(it, incomingKeys)) : -1;
      const existing = firstMatchIdx >= 0 ? cart[firstMatchIdx] : null;
      const normalized = normalizeCartItem(
        {
          ...op.item,
          added_by: op.item.added_by || existing?.added_by,
          added_at: op.item.added_at || existing?.added_at
        },
        firstMatchIdx >= 0 ? firstMatchIdx : cart.length,
        userId,
        now
      );
      normalized.updated_at = now;
      const keys = Array.from(new Set([...incomingKeys, ...getCartItemKeys(normalized)]));
      keys.forEach(k => { delete nextTombstones[k]; });
      const rest = cart.filter(it => !sharesKey(it, keys));
      if (firstMatchIdx >= 0) {
        // Giữ vị trí cũ của item trong giỏ
        const insertAt = cart.slice(0, firstMatchIdx).filter(it => !sharesKey(it, keys)).length;
        rest.splice(insertAt, 0, normalized);
      } else {
        rest.push(normalized);
      }
      return { cart: rest, tombstones: nextTombstones };
    }
    case 'remove': {
      const keys = op.keys.filter(k => k !== null && k !== undefined && String(k) !== '').map(String);
      keys.forEach(k => { nextTombstones[k] = now; });
      const kept: any[] = [];
      for (const it of cart) {
        if (sharesKey(it, keys)) {
          // Tombstone toàn bộ key của item bị xoá để client cũ không gửi lại bằng key khác
          getCartItemKeys(it).forEach(k => { nextTombstones[k] = now; });
        } else {
          kept.push(it);
        }
      }
      return { cart: kept, tombstones: nextTombstones };
    }
    case 'clear': {
      for (const it of cart) {
        getCartItemKeys(it).forEach(k => { nextTombstones[k] = now; });
      }
      return { cart: [], tombstones: nextTombstones };
    }
    case 'update_items': {
      const next = [...cart];
      for (const inc of op.items || []) {
        if (!inc || typeof inc !== 'object') continue;
        const incKeys = getCartItemKeys(inc);
        if (incKeys.length === 0) continue;
        const idx = next.findIndex(it => sharesKey(it, incKeys));
        if (idx < 0) continue; // không hồi sinh item đã bị xoá / không tồn tại
        next[idx] = { ...next[idx], ...inc, updated_at: now };
      }
      return { cart: next, tombstones: nextTombstones };
    }
  }
  return { cart, tombstones: nextTombstones };
}

/**
 * Logic hợp nhất legacy (client gửi cả giỏ) — giữ nguyên hành vi LWW-Element-Set + tombstones cũ.
 */
export function applyLegacySharedCartBody(
  currentCart: any[],
  existingTombstones: Record<string, number>,
  rawItems: any[],
  body: any,
  now: number,
  userId: string
): { cart: any[]; tombstones: Record<string, number> } {
  const items = rawItems.map((item: any, idx: number) => normalizeCartItem(item, idx, userId, now));

  const incomingDeletedKeys: string[] = Array.isArray(body?.deleted_place_ids)
    ? body.deleted_place_ids.map(String).filter(Boolean)
    : (body?.deleted_place_id ? [String(body.deleted_place_id)].filter(Boolean) : []);

  const updatedTombstones: Record<string, number> = { ...existingTombstones };
  for (const delKey of incomingDeletedKeys) {
    if (delKey) updatedTombstones[delKey] = now;
  }

  if (body?.tombstones && typeof body.tombstones === 'object') {
    for (const [k, v] of Object.entries(body.tombstones)) {
      const t = Number(v) || now;
      if (t > (updatedTombstones[k] || 0)) {
        updatedTombstones[k] = t;
      }
    }
  }

  const isExplicitAdd = body?.action === 'add';
  if (isExplicitAdd) {
    for (const inc of items) {
      const keys = getCartItemKeys(inc);
      keys.forEach(k => {
        delete updatedTombstones[k];
      });
    }
  }

  const mergedMap = new Map<string, any>();
  // 1. Giữ các item hiện tại trong DB nếu chưa bị tombstone đánh dấu xóa
  for (const it of currentCart) {
    const keys = getCartItemKeys(it);
    const primaryKey = keys[0] || '';
    if (!primaryKey) continue;

    const itemTime = Number(it.updated_at || 0);
    const isTombstoned = keys.some(k => {
      const t = updatedTombstones[k] || 0;
      return t >= itemTime && t > 0;
    });
    if (isTombstoned) {
      continue;
    }
    mergedMap.set(primaryKey, it);
  }

  // 2. Xử lý các item mới gửi lên
  for (const incoming of items) {
    const keys = getCartItemKeys(incoming);
    const primaryKey = keys[0] || '';
    if (!primaryKey) continue;

    const incomingTime = Number(incoming.updated_at || now);
    const maxTombstoneTime = Math.max(0, ...keys.map(k => updatedTombstones[k] || 0));

    if (!isExplicitAdd && maxTombstoneTime >= incomingTime && maxTombstoneTime > 0) {
      // Item này nằm trong danh sách đã bị xóa và không có timestamp mới hơn -> loại bỏ khỏi giỏ
      mergedMap.delete(primaryKey);
      continue;
    }

    // Người dùng cố ý thêm lại hoặc gửi item hợp lệ: xóa tombstone cũ
    keys.forEach(k => {
      delete updatedTombstones[k];
    });

    const existing = mergedMap.get(primaryKey);
    if (!existing) {
      mergedMap.set(primaryKey, incoming);
    } else {
      const existingTime = Number(existing.updated_at || 0);
      if (incomingTime >= existingTime) {
        mergedMap.set(primaryKey, { ...existing, ...incoming });
      } else {
        mergedMap.set(primaryKey, existing);
      }
    }
  }

  // 3. Xóa dứt điểm các key trong deleted_place_ids khỏi mergedMap (nếu có yêu cầu xóa rõ ràng)
  for (const delKey of incomingDeletedKeys) {
    mergedMap.delete(delKey);
    for (const [mKey, item] of mergedMap.entries()) {
      const itemKeys = getCartItemKeys(item);
      if (itemKeys.includes(delKey)) {
        mergedMap.delete(mKey);
      }
    }
  }

  // 4. Nếu action là 'clear': làm trống hoàn toàn
  if (body?.action === 'clear') {
    mergedMap.clear();
  }

  return { cart: Array.from(mergedMap.values()), tombstones: updatedTombstones };
}

// Đọc giỏ hàng hiện tại từ preferences (ưu tiên draft_cart, rồi shared_cart)
function readPrefsCart(prefs: Record<string, any>): any[] {
  return Array.isArray(prefs.draft_cart)
    ? prefs.draft_cart
    : (Array.isArray(prefs.shared_cart) ? prefs.shared_cart : []);
}

// GET /api/trips/:id/shared-cart — lấy danh sách địa điểm trong giỏ hàng chung
router.get('/:id/shared-cart', requireAuth, async (req: any, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const isAdmin = req.isAdmin === true || user.role === 'admin';
  const inviteToken = req.query.invite_token || req.headers['x-invite-token'] || req.headers['invite-token'];

  try {
    const access = await verifyTripAccess(id, user.id, isAdmin);
    if (!access.trip && !inviteToken) return res.status(404).json({ error: 'Trip not found' });

    // Hỗ trợ kiểm tra invite_token nếu chưa là member chính thức
    if (!access.hasAccess && inviteToken) {
      const tripData = access.trip || (await supabaseAdmin
        .from('trips')
        .select('id, user_id, destination_city, destination_province, destination_lat, destination_lng, preferences, budget_breakdown, updated_at, status')
        .eq('id', id)
        .maybeSingle()).data;

      if (tripData) {
        const tripPrefs = asObject(tripData.preferences);
        const pending = Array.isArray(tripPrefs.pending_invites) ? tripPrefs.pending_invites : [];
        // Mã VIVU so khớp không phân biệt hoa thường; token hex cũ so khớp chính xác
        const normalizedInviteToken = normalizeJoinInput(inviteToken).value;
        // Bỏ qua link mời đã hết hạn (đồng bộ với PUT /join/:token)
        const matchedInvite = pending.find((p: any) =>
          (inviteValueMatches(p?.invite_token, normalizedInviteToken) || inviteValueMatches(p?.invite_code, normalizedInviteToken)) &&
          !(p.expires_at && new Date(p.expires_at) < new Date())
        );
        const isSharedToken =
          inviteValueMatches(tripPrefs.invite_token, normalizedInviteToken) ||
          (inviteValueMatches(tripPrefs.invite_code, normalizedInviteToken) &&
            // invite_code cấp chuyến đi chỉ hợp lệ khi lời mời tương ứng (nếu có) chưa hết hạn
            !pending.some((p: any) =>
              (inviteValueMatches(p?.invite_token, normalizedInviteToken) || inviteValueMatches(p?.invite_code, normalizedInviteToken)) &&
              p.expires_at && new Date(p.expires_at) < new Date()
            ));
        if (matchedInvite || isSharedToken) {
          access.trip = tripData;
          access.hasAccess = true;
        }
      }
    }

    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.hasAccess) return res.status(403).json({ error: 'Bạn không có quyền xem giỏ hàng chung của chuyến đi này' });

    const trip = access.trip;
    if (trip.status && trip.status !== TripStatus.DRAFT) return res.json({ finalized_trip_id: trip.id });

    const prefs = asObject(trip.preferences);
    const breakdown = asObject(trip.budget_breakdown);
    const breakdownCart = breakdown.draft_cart || breakdown.shared_cart;

    const sharedCart = Array.isArray(prefs.draft_cart)
      ? prefs.draft_cart
      : (Array.isArray(prefs.shared_cart)
        ? prefs.shared_cart
        : (Array.isArray(breakdownCart) ? breakdownCart : []));

    const workspaceStage = prefs.workspace_stage || 'collecting';
    const pregenPlaces = filterSavedPlaceSuggestions(trip.destination_city || '', prefs.pregen_places);
    const tombstones = asObject(prefs.cart_tombstones);
    const version = Number(prefs.cart_version) || 0;

    return res.json({
      success: true,
      draft_cart: sharedCart,
      shared_cart: sharedCart,
      items: sharedCart,
      count: sharedCart.length,
      workspace_stage: workspaceStage,
      pregen_places: pregenPlaces,
      tombstones,
      version
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// PUT /api/trips/:id/shared-cart — cập nhật danh sách địa điểm trong giỏ hàng chung (Owner & Collaborators)
// Body mới (ưu tiên): { op?: SharedCartOp, workspace_stage?, pregen_places? } — op áp lên giỏ hiện tại trong DB.
// Body legacy: { draft_cart | shared_cart | items, action?, deleted_place_ids?, tombstones?, workspace_stage?, pregen_places? }
router.put('/:id/shared-cart', requireAuth, async (req: any, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const isAdmin = Boolean(req.isAdmin === true || user.role === 'admin');
  const body = req.body;

  try {
    const access = await verifyTripAccess(id, user.id, isAdmin);

    if (!access.trip) return res.status(404).json({ error: 'Trip not found' });
    if (!access.hasAccess) return res.status(403).json({ error: 'Bạn không có quyền cập nhật giỏ hàng chung của chuyến đi này' });

    const canEdit = access.isOwner || isAdmin || access.role === 'owner' || access.role === 'admin' || access.role === 'editor';
    if (!canEdit) {
      return res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa giỏ hàng của chuyến đi này' });
    }

    const isTripPro = isTripProEntitled(access.trip);
    if (!isTripPro && !isAdmin) {
      return res.status(403).json({
        error: 'Tính năng giỏ hàng chỉ dành cho chuyến đi Pro',
        requires_upgrade: true,
        requires_premium: true
      });
    }

    // Xác định kiểu yêu cầu: op | legacy cả giỏ | chỉ cập nhật stage/pregen
    const hasOp = !Array.isArray(body) && body?.op !== undefined && body?.op !== null;
    if (hasOp) {
      const opError = validateSharedCartOp(body.op);
      if (opError) return res.status(400).json({ error: `Thao tác giỏ hàng không hợp lệ: ${opError}` });
    }

    const legacyItems: any[] | null = hasOp
      ? null
      : (Array.isArray(body)
        ? body
        : (Array.isArray(body?.draft_cart)
          ? body.draft_cart
          : (Array.isArray(body?.shared_cart)
            ? body.shared_cart
            : (Array.isArray(body?.items) ? body.items : null))));

    const hasStage = !Array.isArray(body) && body?.workspace_stage !== undefined;
    const hasPregen = !Array.isArray(body) && body?.pregen_places !== undefined;

    if (!hasOp && !legacyItems && !hasStage && !hasPregen) {
      return res.status(400).json({ error: 'Dữ liệu giỏ hàng không hợp lệ. Vui lòng cung cấp draft_cart hoặc shared_cart.' });
    }

    const reqStage = hasStage ? body.workspace_stage : undefined;

    type CartWriteResult = {
      mergedCart: any[];
      tombstones: Record<string, number>;
      workspaceStage: string;
      pregenPlaces: any[];
      version: number;
    };

    const writeResult = await updateTripOptimistic<CartWriteResult>(
      id,
      'id, preferences, budget_breakdown, updated_at',
      (fresh) => {
        const currentPrefs = asObject(fresh.preferences);
        const currentCart = readPrefsCart(currentPrefs);
        const existingTombstones: Record<string, number> = asObject(currentPrefs.cart_tombstones);
        const now = Date.now();

        let next: { cart: any[]; tombstones: Record<string, number> };
        if (hasOp) {
          next = applySharedCartOp(currentCart, existingTombstones, body.op as SharedCartOp, now, user.id);
        } else if (legacyItems) {
          next = applyLegacySharedCartBody(currentCart, existingTombstones, legacyItems, body, now, user.id);
        } else {
          // Chỉ cập nhật workspace_stage / pregen_places: không đụng tới giỏ hàng
          next = { cart: currentCart, tombstones: { ...existingTombstones } };
        }

        const workspaceStage = (reqStage === 'collecting' || reqStage === 'scheduling')
          ? reqStage
          : (reqStage || currentPrefs.workspace_stage || 'collecting');

        const version = (Number(currentPrefs.cart_version) || 0) + 1;

        const updatedPreferences = {
          ...currentPrefs,
          draft_cart: next.cart,
          shared_cart: next.cart,
          cart_tombstones: next.tombstones,
          workspace_stage: workspaceStage,
          cart_version: version,
          ...(hasPregen ? { pregen_places: filterSavedPlaceSuggestions(access.trip.destination_city || '', body.pregen_places) } : {})
        };

        const currentBreakdown = asObject(fresh.budget_breakdown);
        const updatedBreakdown = {
          ...currentBreakdown,
          draft_cart: next.cart,
          shared_cart: next.cart
        };

        return {
          patch: { preferences: updatedPreferences, budget_breakdown: updatedBreakdown },
          result: {
            mergedCart: next.cart,
            tombstones: next.tombstones,
            workspaceStage,
            pregenPlaces: filterSavedPlaceSuggestions(access.trip.destination_city || '', updatedPreferences.pregen_places),
            version
          }
        };
      },
      { initialTrip: access.trip }
    );

    if (!writeResult.ok) {
      if (writeResult.reason === 'not_found') return res.status(404).json({ error: 'Trip not found' });
      return res.status(409).json({ error: 'Giỏ hàng đang được nhiều người cập nhật cùng lúc, vui lòng thử lại', code: 'CART_CONFLICT' });
    }

    const { mergedCart, tombstones, workspaceStage, pregenPlaces, version } = writeResult.result!;

    // Đồng bộ realtime cho cả nhóm (không await để không làm chậm response)
    void broadcastRealtime(`draft-cart:${id}`, 'shared_cart_synced', {
      tripId: id,
      version,
      draft_cart: mergedCart,
      workspace_stage: workspaceStage,
      ...(hasPregen ? { pregen_places: pregenPlaces } : {}),
      tombstones,
      updated_by: user.id,
      at: Date.now()
    });

    void logActivity(id, user.id, 'edit_item', 'Giỏ hàng nhóm', null, {
      items_count: mergedCart.length
    });

    return res.json({
      success: true,
      message: 'Cập nhật giỏ hàng nhóm thành công',
      draft_cart: mergedCart,
      shared_cart: mergedCart,
      items: mergedCart,
      count: mergedCart.length,
      workspace_stage: workspaceStage,
      tombstones,
      pregen_places: pregenPlaces,
      version
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

export default router;
