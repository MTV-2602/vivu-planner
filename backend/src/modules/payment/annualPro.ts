import { supabaseAdmin, isDbMocked } from '../../config/supabase';
import { getMailTransporter } from '../auth/auth.service';

export const ANNUAL_FAMILY_PLAN = 'annual_family';

export function isFamilyOrder(order: { plan: string; is_family_plan?: boolean | null }) {
  return order.is_family_plan === true || order.plan === ANNUAL_FAMILY_PLAN;
}


export async function getAnnualProUntil(userId: string): Promise<string | null> {
  if (isDbMocked) return null;
  try {
    const { data, error } = await supabaseAdmin.rpc('get_annual_pro_until', { p_user_id: userId });
    return !error && typeof data === 'string' ? data : null;
  } catch {
    return null;
  }
}

export async function getActiveFamilyProUserIds(userIds: string[]): Promise<Set<string>> {
  if (isDbMocked || userIds.length === 0) return new Set();

  const now = new Date().toISOString();
  const [owners, members] = await Promise.all([
    supabaseAdmin.from('annual_pro_families').select('owner_id').in('owner_id', userIds).gt('expires_at', now),
    supabaseAdmin.from('annual_pro_seats').select('member_id, annual_pro_families!inner(expires_at)')
      .in('member_id', userIds).gt('annual_pro_families.expires_at', now),
  ]);
  if (owners.error || members.error) console.warn('[FamilyPro] Could not load all active memberships', owners.error ?? members.error);
  return new Set([
    ...(owners.data ?? []).map(row => row.owner_id),
    ...(members.data ?? []).map(row => row.member_id),
  ]);
}

export async function activateAnnualProOrder(orderId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('activate_annual_pro_order', { p_order_id: orderId, p_user_id: userId });
  if (error) throw new Error(error.message);
  return data === true;
}


export async function sendAnnualProExpiryReminders(frontendUrl: string) {
  const { transporter, senderEmail } = getMailTransporter();
  const { data, error } = await supabaseAdmin.rpc('claim_annual_pro_expiry_reminders');
  if (error) throw error;

  const format = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'long', timeZone: 'Asia/Ho_Chi_Minh' });
  const results = await Promise.allSettled((data ?? []).map(async (row: {
    owner_id: string; expires_at: string; claimed_at: string; email: string;
  }) => {
    let sent = false;
    try {
      await transporter.sendMail({
        from: senderEmail,
        to: row.email,
        subject: 'Gói ViVu Pro Gia Đình sắp hết hạn',
        text: 'Gói ViVu Pro Gia Đình của bạn sẽ hết hạn ngày ' + format.format(new Date(row.expires_at))
          + '. Hãy mở mục Pro Gia Đình trong Chuyến đi để gia hạn cho cả nhóm: '
          + frontendUrl.replace(/\/$/, '') + '/chuyen-di?annual_family=1',
      });
      sent = true;
    } finally {
      const { error: finishError } = await supabaseAdmin.rpc('finish_annual_pro_expiry_reminder', {
        p_owner_id: row.owner_id, p_expires_at: row.expires_at, p_claimed_at: row.claimed_at, p_sent: sent,
      });
      if (finishError) throw finishError;
    }
  }));

  const failed = results.filter(result => result.status === 'rejected').length;
  return { sent: results.length - failed, failed };
}
