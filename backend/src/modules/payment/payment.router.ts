import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { requireAuth } from '../../middleware/requireAuth';
import { requireAdmin } from '../../middleware/requireAdmin';
import { supabaseAdmin } from '../../config/supabase';
import { broadcastRealtime } from '../../utils/realtime';
import {
  createPayOSOrder,
  verifyPayOSWebhook,
  getPayOSOrderInfo,
  cancelPayOSOrder,
  createMoMoOrder,
  verifyMoMoIPN,
  queryMoMoOrderInfo,
  activateOrderById,
  broadcastOrderActivated,
  ORDER_EXPIRATION_MS,
} from './payment.service';
import { generateBookingConfirmationHTML } from '../email/email.service';
import { ANNUAL_FAMILY_PLAN, getAnnualProUntil, isFamilyOrder, sendAnnualProExpiryReminders } from './annualPro';
import {
  PaymentStatus,
  PaymentMethod,
  UserRole,
  DEFAULT_PLANS_CONFIG,
  getProCredits,
} from '../../constants';

// Re-export activateOrderById so other modules can import from router or service
export { activateOrderById } from './payment.service';

const router = Router();

const FRONTEND_URL = process.env.FRONTEND_URL || 'https://vivuai.vercel.app';
// SITE_URL = Domain backend (where /api/* routes live)
const SITE_URL = process.env.SITE_URL || 'https://vivuai.vercel.app';

// ─── Premium Plans Model ─────────────────────────────────────────────────────
export interface PricingPlanItem {
  id: string;
  amount: number;
  original_amount?: number | null;
  label: string;
  duration_days: number;
  quota_total_grant: number;
  description: string;
  sort_order: number;
  is_active: boolean;
  is_unlimited?: boolean;
  family_member_limit?: number;
  features?: string[];
}

export let cachedPlans: PricingPlanItem[] = [];

export async function loadPlansFromDb(): Promise<PricingPlanItem[]> {
  try {
    const { data, error } = await supabaseAdmin
      .from('pricing_plans')
      .select('*')
      .eq('is_active', true)
      .order('sort_order', { ascending: true });

    if (!error && data) {
      cachedPlans = data.map((p: any, idx: number) => ({
        id: String(p.id),
        amount: Number(p.amount ?? p.price ?? 0),
        original_amount: p.original_amount ?? null,
        label: String(p.label || p.name || p.id),
        duration_days: Number(p.duration_days ?? 0),
        quota_total_grant: p.is_unlimited === true ? 0 : Number(p.quota_total_grant ?? 1),
        description: typeof p.description === 'string' ? p.description : '',
        sort_order: Number(p.sort_order ?? idx),
        is_active: p.is_active !== false,
        is_unlimited: p.is_unlimited === true,
        ...(p.is_unlimited === true ? { family_member_limit: p.family_member_limit ?? 3 } : {}),
        features: Array.isArray(p.features) ? p.features : undefined,
      }));
      return cachedPlans;
    }
  } catch (err: any) {
    console.error('[Payment] Error loading plans from DB:', err.message);
  }

  // Fallback nếu DB chưa có bản ghi: dùng 2 gói chuẩn không hardcode alias
  if (cachedPlans.length === 0) {
    cachedPlans = [
      {
        id: 'single_trip',
        amount: DEFAULT_PLANS_CONFIG.single_trip.amount,
        label: DEFAULT_PLANS_CONFIG.single_trip.label,
        duration_days: DEFAULT_PLANS_CONFIG.single_trip.duration_days,
        quota_total_grant: DEFAULT_PLANS_CONFIG.single_trip.quota_total_grant,
        description: DEFAULT_PLANS_CONFIG.single_trip.description,
        sort_order: 1,
        is_active: true,
      },
      {
        id: 'monthly',
        amount: DEFAULT_PLANS_CONFIG.monthly.amount,
        label: DEFAULT_PLANS_CONFIG.monthly.label,
        duration_days: DEFAULT_PLANS_CONFIG.monthly.duration_days,
        quota_total_grant: DEFAULT_PLANS_CONFIG.monthly.quota_total_grant,
        description: DEFAULT_PLANS_CONFIG.monthly.description,
        sort_order: 2,
        is_active: true,
      },
    ];
  }
  return cachedPlans;
}

// Đối tượng tương thích ngược cho các nơi import PREMIUM_PLANS
export const PREMIUM_PLANS: Record<string, any> = new Proxy({} as any, {
  get: (_target, prop: string) => {
    const found = cachedPlans.find((p) => p.id === prop);
    if (found) return found;
    return (DEFAULT_PLANS_CONFIG as any)[prop];
  },
});

// ─── POST /api/payment/create-order ─────────────────────────────────────────
router.post('/create-order', requireAuth, async (req: any, res: Response) => {
  try {
    const { method, plan, buyerName, buyerEmail, buyerPhone, replacePersonal } = req.body;
    const userId = req.user!.id;

    // 1. Validate phương thức thanh toán TRƯỚC KHI ghi đơn vào DB
    if (!method || ![PaymentMethod.PAYOS, PaymentMethod.MOMO].includes(method)) {
      return res.status(400).json({
        error: 'Phương thức thanh toán không hợp lệ (Vui lòng chọn payos hoặc momo).',
      });
    }

    if (!plan) {
      return res.status(400).json({ error: 'Vui lòng chọn gói cước (plan).' });
    }

    const plans = await loadPlansFromDb();
    const planConfig = plans.find((p) => p.id === plan && p.is_active);
    if (!planConfig) {
      return res.status(400).json({ error: 'Gói cước không hợp lệ hoặc đã ngừng hoạt động.' });
    }

    // 2. Validate số tiền: số nguyên VND > 0
    const amount = Number(planConfig.amount);
    if (!Number.isInteger(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Số tiền gói cước không hợp lệ.' });
    }

    // 3. Kiểm tra tài khoản admin: admin đã có đặc quyền vô hạn, không cần mua
    const { data: currentProfile } = await supabaseAdmin
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .maybeSingle();

    if (req.isAdmin || currentProfile?.role === UserRole.ADMIN) {
      return res.status(400).json({
        error: 'Tài khoản Quản trị viên đã có toàn quyền truy cập, không cần mua gói.',
      });
    }

    if (planConfig.is_unlimited) {
      const { data: canPurchase, error } = await supabaseAdmin.rpc('can_purchase_annual_pro', { p_user_id: userId });
      if (error) return res.status(503).json({ error: 'Chưa thể mở thanh toán gói Gia Đình.' });
      if (!canPurchase) return res.status(409).json({ error: 'Bạn đang là thành viên của một nhóm Gia Đình. Hãy rời nhóm trước khi mua gói.' });
      const { data: hasPersonal, error: personalError } = await supabaseAdmin.rpc('has_individual_pro', { p_user_id: userId });
      if (personalError) return res.status(503).json({ error: 'Chưa thể kiểm tra gói Pro cá nhân.' });
      if (hasPersonal && replacePersonal !== true) {
        return res.status(409).json({ code: 'CONFIRM_REPLACE_PERSONAL', error: 'Xác nhận thay thế gói Pro cá nhân trước khi mua Gia Đình.' });
      }
    } else if (await getAnnualProUntil(userId)) {
      return res.status(409).json({ code: 'ACTIVE_FAMILY_PLAN', error: 'Bạn đang dùng Gia Đình. Hãy đợi gói hết hạn hoặc rời nhóm nếu là thành viên.' });
    }

    const orderCode = Date.now();
    const orderId = `VIVU${orderCode}`;
    const description = `ViVu Pro ${planConfig.label}`;
    const returnUrl = `${FRONTEND_URL}/chuyen-di?payment=success&orderId=${orderId}`
      + (planConfig.is_unlimited ? '&annual_family=1' : '');
    const cancelUrl = `${FRONTEND_URL}/chuyen-di?payment=cancelled`;
    const ipnUrl = `${SITE_URL}/api/payment/momo-ipn`;

    // Lưu cấu hình quyền lợi của đơn tại thời điểm thanh toán.
    const quotaGranted = planConfig.is_unlimited ? 0 : Number(planConfig.quota_total_grant ?? 1);
    const pendingOrder = {
      id: orderId,
      user_id: userId,
      method,
      plan: planConfig.id,
      amount,
      quota_granted: quotaGranted,
      is_family_plan: Boolean(planConfig.is_unlimited),
      replace_personal: replacePersonal === true,
      duration_days_granted: Number(planConfig.duration_days ?? 0),
      status: PaymentStatus.PENDING,
      order_code: String(orderCode),
      created_at: new Date().toISOString(),
    };
    const { error: dbErr } = await supabaseAdmin.from('payment_orders').insert(pendingOrder);
    const checkoutConflicts: Record<string, string> = {
      ALREADY_IN_FAMILY: 'Bạn đang thuộc một nhóm Gia Đình.',
      ACTIVE_FAMILY_PLAN: 'Bạn đang dùng gói Gia Đình.',
      CONFIRM_REPLACE_PERSONAL: 'Xác nhận thay thế gói Pro cá nhân trước khi mua Gia Đình.',
      PLAN_PRICE_CHANGED: 'Giá gói vừa thay đổi. Vui lòng tải lại bảng giá.',
      PLAN_NOT_AVAILABLE: 'Gói cước hiện không mở bán.',
      PRO_CHECKOUT_PENDING: 'Bạn đang có một đơn chờ thanh toán. Hãy hoàn tất hoặc hủy đơn đó.',
    };
    if (dbErr && checkoutConflicts[dbErr.message]) {
      return res.status(409).json({ code: dbErr.message, error: checkoutConflicts[dbErr.message] });
    }
    if (dbErr) {
      throw new Error(`Database error saving payment order: ${dbErr.message}`);
    }

    // 6. Gọi cổng thanh toán
    if (method === PaymentMethod.PAYOS) {
      try {
        const payosData = await createPayOSOrder({
          orderCode,
          amount,
          description,
          returnUrl,
          cancelUrl,
          buyerName,
          buyerEmail,
          buyerPhone,
        });

        return res.json({
          success: true,
          method: PaymentMethod.PAYOS,
          checkoutUrl: payosData.checkoutUrl,
          qrCode: payosData.qrCode,
          accountNumber: payosData.accountNumber,
          accountName: payosData.accountName,
          bin: payosData.bin,
          description: payosData.description,
          orderCode: payosData.orderCode,
          orderId,
          amount,
          plan: planConfig,
        });
      } catch (payosErr: any) {
        console.error('[Payment] PayOS call failed:', payosErr.message);
        // Đánh dấu đơn cancelled để không để pending rác
        await supabaseAdmin
          .from('payment_orders')
          .update({
            status: PaymentStatus.CANCELLED,
            cancelled_at: new Date().toISOString(),
          })
          .eq('id', orderId);

        return res.status(502).json({
          error: `Không thể kết nối cổng PayOS: ${payosErr.message}`,
        });
      }
    }

    if (method === PaymentMethod.MOMO) {
      try {
        const requestId = `${orderId}-${Date.now()}`;
        const momoData = await createMoMoOrder({
          orderId,
          amount,
          orderInfo: description,
          redirectUrl: returnUrl,
          ipnUrl,
          requestId,
        });

        return res.json({
          success: true,
          method: PaymentMethod.MOMO,
          payUrl: momoData.payUrl,
          deeplink: momoData.deeplink,
          qrCodeUrl: momoData.qrCodeUrl,
          orderId: momoData.orderId,
          amount,
          plan: planConfig,
        });
      } catch (momoErr: any) {
        console.error('[Payment] MoMo call failed:', momoErr.message);
        // Đánh dấu đơn cancelled để không để pending rác
        await supabaseAdmin
          .from('payment_orders')
          .update({
            status: PaymentStatus.CANCELLED,
            cancelled_at: new Date().toISOString(),
          })
          .eq('id', orderId);

        return res.status(502).json({
          error: `Không thể kết nối cổng MoMo: ${momoErr.message}`,
        });
      }
    }
  } catch (err: any) {
    console.error('[Payment] create-order error:', err.message);
    return res.status(500).json({
      error: `Lỗi hệ thống: ${err.message}`,
    });
  }
});

// ─── POST & GET /api/payment/payos-webhook ─────────────────────────────────
router.get('/payos-webhook', (_req: Request, res: Response) => {
  return res.json({ success: true, message: 'PayOS webhook endpoint is active' });
});

router.post('/payos-webhook', async (req: Request, res: Response) => {
  try {
    const { code, desc, data } = req.body;

    // Handle PayOS webhook registration & test pings from Dashboard
    // Khi PAYOS_CHECKSUM_KEY chưa được cấu hình, trả về active mà không kích hoạt
    if (
      (!data && (code === '00' || desc === 'success')) ||
      req.body.webhookUrl ||
      data?.orderCode === 123 ||
      desc === 'Webhook confirmation' ||
      !process.env.PAYOS_CHECKSUM_KEY
    ) {
      return res.json({ success: true, message: 'Webhook endpoint active' });
    }

    const isValid = verifyPayOSWebhook(req.body);
    if (!isValid) {
      console.warn('[Payment] PayOS Webhook signature verification failed');
      return res.status(400).json({ error: 'Invalid webhook signature' });
    }

    if (data?.code === '00' || data?.desc === 'success' || data?.status === 'PAID' || code === '00') {
      const numericCode = String(data.orderCode);
      const vivuOrderId = numericCode.startsWith('VIVU') ? numericCode : `VIVU${numericCode}`;
      await activateOrderById(vivuOrderId, {
        source: 'gateway',
        confirmedAmount: Number(data.amount),
        gatewayPaid: true,
      });
    }

    return res.json({ success: true });
  } catch (err: any) {
    console.error('[Payment] PayOS webhook error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/payment/momo-ipn ─────────────────────────────────────────────
router.post('/momo-ipn', async (req: Request, res: Response) => {
  try {
    const isValid = verifyMoMoIPN(req.body);
    if (!isValid) {
      console.warn('[Payment] MoMo IPN signature verification failed');
      return res.status(400).json({ error: 'Invalid IPN signature' });
    }

    const { resultCode, orderId, amount } = req.body;
    if (resultCode === 0 && orderId) {
      await activateOrderById(orderId, {
        source: 'gateway',
        confirmedAmount: Number(amount),
        gatewayPaid: true,
      });
    }

    // MoMo v2 spec: HTTP 204 No Content hoặc 200
    return res.status(204).send();
  } catch (err: any) {
    console.error('[Payment] MoMo IPN error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/payment/cancel-order ─────────────────────────────────────────
router.post('/cancel-order', requireAuth, async (req: any, res: Response) => {
  try {
    const { orderId, orderCode } = req.body;
    const target = orderId || orderCode;
    if (!target) {
      return res.status(400).json({ error: 'Vui lòng cung cấp orderId hoặc orderCode.' });
    }

    const vivuId = String(target).startsWith('VIVU') ? String(target) : `VIVU${target}`;
    const numericCode = String(target).replace(/\D/g, '');

    const { data: order, error: fetchErr } = await supabaseAdmin
      .from('payment_orders')
      .select('*')
      .or(`id.eq.${vivuId},order_code.eq.${numericCode}`)
      .maybeSingle();

    if (fetchErr || !order) {
      return res.status(404).json({ error: 'Không tìm thấy đơn hàng.' });
    }

    if (order.user_id !== req.user?.id && req.user?.role !== UserRole.ADMIN) {
      return res.status(403).json({ error: 'Bạn không có quyền thao tác với đơn hàng này.' });
    }

    if (order.status === PaymentStatus.COMPLETED) {
      return res.status(400).json({ error: 'Đơn hàng đã thanh toán thành công, không thể hủy.' });
    }

    if (order.status === PaymentStatus.CANCELLED) {
      return res.json({ success: true, message: 'Đơn hàng đã được hủy trước đó.' });
    }

    // Kiểm tra cổng trước khi hủy: nếu khách đã thanh toán thành công thì kích hoạt thay vì hủy!
    let alreadyPaid = false;
    if (order.method === PaymentMethod.PAYOS) {
      const info = await getPayOSOrderInfo(order.order_code || numericCode);
      if (info?.status === 'PAID') {
        alreadyPaid = true;
      }
    } else if (order.method === PaymentMethod.MOMO) {
      const info = await queryMoMoOrderInfo(order.id);
      if (info && info.resultCode === 0) {
        alreadyPaid = true;
      }
    }

    if (alreadyPaid) {
      const actResult = await activateOrderById(order.id, { source: 'gateway' });
      const activated = actResult.activated || actResult.reason === 'already_completed';
      if (!activated) {
        return res.status(409).json({ error: 'Cổng thanh toán đã ghi nhận tiền. Đơn đang chờ đối soát và không thể hủy.' });
      }
      return res.json({
        success: true,
        paid: true,
        activated,
        message: 'Đơn hàng đã được thanh toán trước khi hủy! Gói đã được kích hoạt thành công.',
      });
    }

    // Best-effort hủy đơn ở cổng PayOS
    if (order.method === PaymentMethod.PAYOS && order.order_code) {
      await cancelPayOSOrder(order.order_code, 'Khách hàng bấm hủy trên hệ thống').catch(() => {});
    }

    const { data: cancelled, error: cancelErr } = await supabaseAdmin
      .from('payment_orders')
      .update({
        status: PaymentStatus.CANCELLED,
        cancelled_at: new Date().toISOString(),
      })
      .eq('id', order.id)
      .eq('status', PaymentStatus.PENDING)
      .select('id').maybeSingle();

    if (cancelErr) {
      throw cancelErr;
    }
    if (!cancelled) return res.status(409).json({ error: 'Trạng thái đơn vừa thay đổi. Vui lòng tải lại lịch sử giao dịch.' });

    console.log(`[Payment] Order ${order.id} cancelled by user ${req.user.id}`);
    return res.json({ success: true, message: 'Đã hủy đơn hàng thành công.' });
  } catch (err: any) {
    console.error('[Payment] cancel-order error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/payment/check-order/:orderCode ────────────────────────────────
router.get('/check-order/:orderCode', requireAuth, async (req: any, res: Response) => {
  try {
    await autoCancelExpiredOrders();
    const { orderCode } = req.params;
    const vivuId = orderCode.startsWith('VIVU') ? orderCode : `VIVU${orderCode}`;
    const numericCode = orderCode.startsWith('VIVU') ? orderCode.replace('VIVU', '') : orderCode;

    // 1. Kiểm tra đơn trong DB
    const { data: order } = await supabaseAdmin
      .from('payment_orders')
      .select('id, status, user_id, plan, method, order_code, amount, is_family_plan')
      .or(`id.eq.${vivuId},order_code.eq.${numericCode}`)
      .maybeSingle();

    if (order && order.user_id !== req.user?.id && req.user?.role !== UserRole.ADMIN) {
      return res.status(403).json({ success: false, paid: false, error: 'Không có quyền kiểm tra đơn hàng này.' });
    }

    if (order?.status === PaymentStatus.COMPLETED) {
      if (!isFamilyOrder(order)) return res.json({ success: true, paid: true, status: 'PAID' });
      const result = await activateOrderById(order.id, { source: 'gateway' });
      const settled = result.activated || result.reason === 'already_completed';
      return res.json({ success: settled, paid: settled, status: settled ? 'PAID' : 'ACTIVATION_PENDING' });
    }

    // 2. Chỉ gọi cổng thanh toán tương ứng với phương thức của đơn
    if (order?.method === PaymentMethod.PAYOS) {
      const payosInfo = await getPayOSOrderInfo(order.order_code || numericCode);
      if (payosInfo && (payosInfo.status === 'PAID' || payosInfo.code === '00')) {
        const actRes = await activateOrderById(order.id, { source: 'gateway' });
        if (actRes.activated || actRes.reason === 'already_completed') {
          return res.json({ success: true, paid: true, status: 'PAID' });
        }
      }
    } else if (order?.method === PaymentMethod.MOMO) {
      const momoInfo = await queryMoMoOrderInfo(order.id);
      if (momoInfo && momoInfo.resultCode === 0) {
        const actRes = await activateOrderById(order.id, { source: 'gateway' });
        if (actRes.activated || actRes.reason === 'already_completed') {
          return res.json({ success: true, paid: true, status: 'PAID' });
        }
      }
    }

    return res.json({ success: true, paid: false, status: order?.status || 'PENDING' });
  } catch (err: any) {
    return res.json({ success: false, paid: false, error: err.message });
  }
});

// ─── GET /api/payment/verify-return ──────────────────────────────────────────
router.get('/verify-return', async (req: Request, res: Response) => {
  const orderId = req.query.orderId ?? req.query.orderCode;
  if (typeof orderId !== 'string' || !/^(?:VIVU)?\d+$/.test(orderId)) {
    return res.json({ success: false, message: 'Mã đơn thanh toán không hợp lệ.' });
  }
  const result = await activateOrderById(orderId, { source: 'gateway' });
  const success = result.activated || result.reason === 'already_completed';
  return res.json({ success, message: success ? 'Đã kích hoạt gói Pro.' : 'Thanh toán chưa được kích hoạt. Vui lòng kiểm tra lại đơn.' });
});

// ─── GET /api/payment/diagnose ────────────────────────────────────────────────
router.get('/diagnose', requireAuth, requireAdmin, async (req: Request, res: Response) => {
  try {
    await loadPlansFromDb();
    const email = req.query.email as string;
    if (!email) {
      return res.status(400).json({ error: 'Vui lòng cung cấp email query parameter (?email=...)' });
    }

    const { data: listData, error: listErr } = await supabaseAdmin.auth.admin.listUsers();
    if (listErr) {
      return res.status(500).json({ error: 'Lỗi lấy danh sách user từ auth: ' + listErr.message });
    }

    const userObj = (listData.users as any[]).find(
      (u: any) => u.email?.toLowerCase().trim() === String(email).toLowerCase().trim()
    );
    if (!userObj) {
      return res.status(404).json({ error: `Không tìm thấy user nào với email: ${email} trong auth.users` });
    }

    const userId = userObj.id;

    const { data: profile, error: profileErr } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    const { data: orders, error: ordersErr } = await supabaseAdmin
      .from('payment_orders')
      .select('*')
      .eq('user_id', userId);

    const latestOrder = orders?.find((o) => o.status === 'completed' || o.status === 'success');
    const activationSuccess = false;
    const activationError: string | null = null;

    return res.json({
      success: true,
      email,
      userId,
      userCreatedAt: userObj.created_at,
      profile,
      profileErr: profileErr?.message || null,
      orders,
      ordersErr: ordersErr?.message || null,
      latestOrder,
      activationSuccess,
      activationError,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ─── GET /api/payment/plans ───────────────────────────────────────────────────
router.get('/plans', async (_req: Request, res: Response) => {
  try {
    const plans = await loadPlansFromDb();
    return res.json({
      success: true,
      plans,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/payment/status ─────────────────────────────────────────────────
router.get('/status', requireAuth, async (req: any, res: Response) => {
  try {
    await autoCancelExpiredOrders();
    const userId = req.user!.id;

    let profile: any = null;
    let dbWarning: string | null = null;
    try {
      const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      if (error) {
        console.error('[Payment Status] Supabase select error:', error.message);
        dbWarning = error.message;
      } else {
        profile = data;
      }
    } catch (err: any) {
      console.error('[Payment Status] Supabase query crashed:', err.message);
      dbWarning = err.message;
    }

    const isAdmin = req.isAdmin === true || profile?.role === UserRole.ADMIN;
    const now = new Date();
    const proInfo = getProCredits(profile, now);

    let planName = 'Chưa có gói Pro';
    let planId = 'none';

    if (isAdmin) {
      planName = 'Gói Admin Đặc Quyền (Vô hạn)';
      planId = 'admin';
    } else if (proInfo.proCredits > 0 && proInfo.monthlyCredits > 0) {
      planName = 'Gói theo lượt + Gói theo ngày';
      planId = 'combo';
    } else if (proInfo.proCredits > 0 && proInfo.monthlyCredits === 0) {
      planId = 'single_trip';
      try {
        const { data: latestOrder } = await supabaseAdmin
          .from('payment_orders')
          .select('plan')
          .eq('user_id', userId)
          .in('status', ['completed', 'success'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (latestOrder?.plan) {
          const plans = await loadPlansFromDb();
          const matchedPlan = plans.find((p) => p.id === latestOrder.plan);
          planName = matchedPlan?.label || 'Gói Chuyến Đơn';
          planId = matchedPlan?.id || 'single_trip';
        } else {
          planName = profile?.pro_trial_granted && proInfo.proCredits === 1 ? 'Pro dùng thử' : 'Ví Pro';
        }
      } catch {
        planName = 'Gói Chuyến Đơn';
      }
    } else if (proInfo.proCredits === 0 && proInfo.monthlyCredits > 0) {
      planId = 'monthly';
      try {
        const { data: latestOrder } = await supabaseAdmin
          .from('payment_orders')
          .select('plan')
          .eq('user_id', userId)
          .in('status', ['completed', 'success'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (latestOrder?.plan) {
          const plans = await loadPlansFromDb();
          const matchedPlan = plans.find((p) => p.id === latestOrder.plan);
          planName = matchedPlan?.label || 'Gói 1 Tháng';
          planId = matchedPlan?.id || 'monthly';
        } else {
          planName = 'Gói 1 Tháng';
        }
      } catch {
        planName = 'Gói 1 Tháng';
      }
    }

    const { data: familyState } = isAdmin ? { data: null } : await supabaseAdmin.rpc('get_annual_pro_family', {
      p_user_id: userId, p_email: req.user?.email ?? '',
    });
    const annualUntil = await getAnnualProUntil(userId);
    if (annualUntil && !isAdmin) {
      planId = familyState?.planId ?? ANNUAL_FAMILY_PLAN;
      const { data: familyPlan } = await supabaseAdmin.from('pricing_plans').select('label').eq('id', planId).maybeSingle();
      planName = familyPlan?.label || 'ViVu Pro Gia Đình';
    }
    const isPremium = isAdmin || Boolean(annualUntil) || proInfo.total > 0;
    const hasActiveMonthly = !isAdmin && proInfo.hasActiveMonthly && proInfo.monthlyCredits > 0;

    return res.json({
      isPremium,
      annualUntil,
      familyRole: annualUntil ? familyState?.role ?? null : null,
      hasIndividualPro: !annualUntil && familyState?.hasIndividualPro === true,
      familyActivationPending: familyState?.needsActivation === true,
      remainingTrips: isAdmin ? 9999 : annualUntil ? 0 : proInfo.total,
      singleCredits: isAdmin ? 9999 : annualUntil ? 0 : proInfo.proCredits,
      monthlyCredits: isAdmin || annualUntil ? 0 : (hasActiveMonthly ? proInfo.monthlyCredits : 0),
      monthlyUntil: isAdmin ? null : (profile?.premium_until || null),
      rawMonthlyCredits: isAdmin ? 0 : Number(profile?.monthly_credits ?? 0),
      monthlyRemainingDays: hasActiveMonthly ? proInfo.monthlyRemainingDays : null,
      planName,
      planId,
      dbWarning,
      premiumUntil: hasActiveMonthly ? proInfo.monthlyUntil : null,
      remainingDays: hasActiveMonthly ? proInfo.monthlyRemainingDays : null,
      hasActiveMonthly,
    });
  } catch (err: any) {
    return res.json({
      isPremium: false,
      remainingTrips: 0,
      singleCredits: 0,
      monthlyCredits: 0,
      monthlyUntil: null,
      monthlyRemainingDays: null,
      planName: 'Chưa có gói Pro',
      planId: 'none',
      dbWarning: err.message,
      premiumUntil: null,
      remainingDays: null,
      hasActiveMonthly: false,
    });
  }
});

// ─── GET /api/payment/my-orders ─────────────────────────────────────────────
router.get('/pro-family/expiry-reminders', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.get('Authorization') !== 'Bearer ' + secret) return res.sendStatus(401);
  try {
    const result = await sendAnnualProExpiryReminders(FRONTEND_URL);
    return res.status(result.failed ? 503 : 200).json(result);
  } catch (error: any) {
    console.error('[Family expiry reminders]', error.message);
    return res.status(503).json({ error: 'Chưa gửi được email nhắc gia hạn.' });
  }
});

router.get('/pro-family', requireAuth, async (req, res) => {
  const { data, error } = await supabaseAdmin.rpc('get_annual_pro_family', {
    p_user_id: req.user!.id,
    p_email: req.user!.email ?? '',
  });
  if (error) return res.status(503).json({ error: 'Không tải được nhóm Pro. Vui lòng thử lại.' });
  if (typeof data?.hasIndividualPro !== 'boolean') {
    return res.status(503).json({ error: 'Nhóm Pro cần bản cập nhật Supabase 20261128000006.' });
  }
  return res.json(data);
});

router.post('/pro-family/recover', requireAuth, async (req, res) => {
  const userId = req.user!.id;
  const [orders, purchases] = await Promise.all([
    supabaseAdmin.from('payment_orders').select('id').eq('user_id', userId).eq('status', 'completed')
      .eq('is_family_plan', true).in('method', ['payos', 'momo']).order('created_at', { ascending: true }),
    supabaseAdmin.from('annual_pro_purchases').select('order_id').eq('owner_id', userId),
  ]);
  if (orders.error || purchases.error) return res.status(503).json({ error: 'Chưa thể đối soát đơn Gia Đình.' });
  const activatedIds = new Set((purchases.data ?? []).map(order => order.order_id));
  const missing = (orders.data ?? []).filter(order => !activatedIds.has(order.id));
  if (!missing.length) return res.json({ success: true });
  let failed = false;
  for (const order of missing) {
    const result = await activateOrderById(order.id, { source: 'gateway' });
    if (!result.activated && result.reason !== 'already_completed') failed = true;
  }
  if (failed) return res.status(409).json({ error: 'Một đơn chưa đối soát được với cổng thanh toán. Hãy thử lại hoặc liên hệ hỗ trợ.' });
  return res.json({ success: true });
});

router.post('/pro-family', requireAuth, async (req, res) => {
  const { action, email, seatId, code, replacePersonal } = req.body || {};
  const seatActions = ['accept', 'decline', 'remove'];
  if (![...seatActions, 'invite', 'leave', 'join_code'].includes(action)
    || (replacePersonal !== undefined && (typeof replacePersonal !== 'boolean'
      || (replacePersonal && action !== 'accept' && action !== 'join_code')))
    || (action === 'invite' && email != null && (typeof email !== 'string' || email.length > 254))
    || (action === 'join_code' && (typeof code !== 'string' || !/^GD-[0-9A-F]{16}$/i.test(code.trim())))
    || (seatActions.includes(action) && (typeof seatId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(seatId)))) {
    return res.status(400).json({ error: 'Thông tin thay đổi nhóm Pro không hợp lệ.' });
  }

  const { error } = await supabaseAdmin.rpc('change_annual_pro_family', {
    p_user_id: req.user!.id,
    p_email: req.user!.email ?? '',
    p_action: replacePersonal ? action + '_replace_personal' : action,
    p_target_email: action === 'invite' ? email ?? null : action === 'join_code' ? code.trim() : null,
    p_seat_id: seatActions.includes(action) ? seatId : null,
  });
  if (error) {
    const errors: Record<string, string> = {
      FAMILY_OWNER_REQUIRED: 'Chỉ chủ gói còn hạn mới được mời thành viên.',
      INVALID_INVITE_EMAIL: 'Nhập email hợp lệ của người bạn muốn mời.',
      FAMILY_FULL: 'Nhóm đã dùng hết số chỗ dành cho thành viên của gói.',
      FAMILY_CHECKOUT_PENDING: 'Bạn có đơn Pro đang chờ thanh toán. Hãy hủy đơn trước khi tham gia nhóm.',
      INDIVIDUAL_PRO_ACTIVE: 'Tài khoản còn lượt Pro cá nhân. Xác nhận hủy gói cá nhân để tham gia nhóm.',
      ALREADY_IN_FAMILY: 'Bạn đã có gói năm hoặc đang thuộc một nhóm Pro khác.',
      INVITATION_UNAVAILABLE: 'Lời mời đã hết hạn hoặc không dành cho tài khoản này.',
    };
    return res.status(errors[error.message] ? 409 : 503).json({ error: errors[error.message] ?? 'Không lưu được thay đổi nhóm Pro.' });
  }
  return res.json({ success: true });
});

router.get('/my-orders', requireAuth, async (req: any, res: Response) => {
  try {
    const userId = req.user!.id;
    const { data: orders, error } = await supabaseAdmin
      .from('payment_orders')
      .select('id, amount, plan, method, status, order_code, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw error;
    return res.json({ success: true, orders: orders || [] });
  } catch (err: any) {
    console.error('[Payment] my-orders error:', err.message);
    return res.status(500).json({ error: `Lỗi lấy lịch sử giao dịch: ${err.message}` });
  }
});

// ─── POST /api/payment/bookings ──────────────────────────────────────────────
router.post('/bookings', requireAuth, async (req: any, res: Response) => {
  try {
    const userId = req.user!.id;
    const {
      tripId,
      tripTitle,
      destinationCity,
      startDate,
      endDate,
      guestName,
      guestEmail,
      guestPhone,
      guestCount,
      selectedItems,
      totalCost,
    } = req.body;

    const bookingCode = `BK${Date.now().toString(36).toUpperCase()}`;
    const token = crypto.randomBytes(24).toString('hex');
    const confirmUrl = `${FRONTEND_URL}/api/payment/bookings/confirm/${token}`;

    const emailHTML = generateBookingConfirmationHTML({
      guestName,
      tripTitle,
      destinationCity,
      startDate,
      endDate,
      guestCount,
      items: selectedItems,
      totalCost,
      confirmUrl,
      bookingCode,
    });

    const { error } = await supabaseAdmin
      .from('bookings')
      .insert({
        id: bookingCode,
        user_id: userId,
        trip_id: tripId,
        token,
        guest_name: guestName,
        guest_email: guestEmail,
        guest_phone: guestPhone,
        guest_count: guestCount,
        items: selectedItems,
        total_cost: totalCost,
        status: 'pending',
        created_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (error) {
      throw new Error(`Database error saving booking: ${error.message}`);
    }

    return res.status(201).json({
      success: true,
      bookingCode,
      confirmUrl,
      emailHTML,
      message: `Đã tạo yêu cầu đặt dịch vụ! Mã: ${bookingCode}`,
    });
  } catch (err: any) {
    console.error('[Booking] create error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/payment/bookings/confirm/:token ────────────────────────────────
router.get('/bookings/confirm/:token', async (req: Request, res: Response) => {
  try {
    const { token } = req.params;
    const { data: booking, error } = await supabaseAdmin
      .from('bookings')
      .update({ status: 'confirmed', confirmed_at: new Date().toISOString() })
      .eq('token', token)
      .eq('status', 'pending')
      .select()
      .single();

    if (error || !booking) {
      return res.redirect(`${FRONTEND_URL}/?booking_error=invalid_or_expired`);
    }

    return res.redirect(`${FRONTEND_URL}/chuyen-di/${booking.trip_id}?booking_confirmed=${booking.id}`);
  } catch (err: any) {
    return res.redirect(`${FRONTEND_URL}/?booking_error=server_error`);
  }
});

// ─── Helpers ─────────────────────────────────────────────────────────────────
export async function autoCancelExpiredOrders() {
  try {
    const expiredThreshold = new Date(Date.now() - ORDER_EXPIRATION_MS).toISOString();
    const { data: expiredOrders, error: fetchErr } = await supabaseAdmin
      .from('payment_orders')
      .select('id, order_code, method')
      .eq('status', PaymentStatus.PENDING)
      .lt('created_at', expiredThreshold);

    if (fetchErr) {
      console.error('[Payment] Error fetching expired orders:', fetchErr.message);
      return;
    }

    if (expiredOrders && expiredOrders.length > 0) {
      for (const ord of expiredOrders) {
        if (ord.method === PaymentMethod.PAYOS && ord.order_code) {
          await cancelPayOSOrder(ord.order_code, 'Đơn hàng hết hạn thanh toán').catch(() => {});
        }
      }

      const { error: updateErr } = await supabaseAdmin
        .from('payment_orders')
        .update({
          status: PaymentStatus.CANCELLED,
          cancelled_at: new Date().toISOString(),
        })
        .eq('status', PaymentStatus.PENDING)
        .lt('created_at', expiredThreshold);

      if (updateErr) {
        console.error('[Payment] Error auto-cancelling expired orders:', updateErr.message);
      } else {
        console.log(`[Payment] Auto-cancelled ${expiredOrders.length} expired orders`);
      }
    }
  } catch (err: any) {
    console.error('[Payment] Exception auto-cancelling expired orders:', err.message);
  }
}

export default router;
