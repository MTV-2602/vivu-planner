import { supabaseAdmin, isDbMocked } from '../../config/supabase';

export const ANNUAL_FAMILY_PLAN = 'annual_family';
export const ANNUAL_FAMILY_AMOUNT = 210_000;

export async function getAnnualProUntil(userId: string): Promise<string | null> {
  if (isDbMocked) return null;
  try {
    const { data, error } = await supabaseAdmin.rpc('get_annual_pro_until', { p_user_id: userId });
    return !error && typeof data === 'string' ? data : null;
  } catch {
    return null;
  }
}

export async function activateAnnualProOrder(orderId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('activate_annual_pro_order', { p_order_id: orderId, p_user_id: userId });
  if (error) throw new Error(error.message);
  return data === true;
}
