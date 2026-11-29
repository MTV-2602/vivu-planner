import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../../config/supabase';
import { UserRole } from '../../constants';
import { requireAuth } from '../../middleware/requireAuth';
import { asyncHandler } from '../../utils/asyncHandler';
import { formatVNLocalDate, generateDateBuckets, resolveDateRange } from '../admin/admin.helpers';
import { AD_SIZES, Ad, AdPage, isAdPage, isAdTarget, parseAdImage, selectAds, validateAd } from './ads.helpers';

const publicAds = Router();
const adminAds = Router();
const table = 'advertisements';
const fields = 'id,title,description,image_url,target_url,targets,mode,enabled,redisplay_minutes,starts_at,ends_at,created_at';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const settingsTable = 'advertisement_settings';
const migrationMessage = 'Cần cập nhật Supabase để sử dụng cỡ quảng cáo chung và biểu đồ lượt bấm.';
const missingTable = (code: string) => code === 'PGRST205' || code === '42P01';

async function listAds(page?: AdPage, now = Date.now()): Promise<Ad[]> {
  const ads: Ad[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const selection = page ? fields : `${fields},advertisement_clicks(target,click_count)`;
    let query = supabaseAdmin.from(table).select(selection)
      .order('created_at', { ascending: false }).order('id').range(offset, offset + pageSize - 1);
    if (page) {
      query = query.contains('target_pages', [page]).eq('enabled', true)
        .or(`ends_at.is.null,ends_at.gt.${new Date(now).toISOString()}`);
    }
    const { data, error } = await query.overrideTypes<Ad[], { merge: false }>();
    if (error) throw new Error('Không tải được quảng cáo.', { cause: error });
    ads.push(...data);
    if (data.length < pageSize) return ads;
  }
}

function readSettings() {
  return supabaseAdmin.from(settingsTable).select('side_size').eq('id', true).single();
}

const clickPath = '/:page/:position/:id/click';
publicAds.head(clickPath, (_req, res) => res.status(405).end());
publicAds.get(clickPath, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  const { page, position, id } = req.params;
  const target = `${page}_${position}`;
  if (!isAdTarget(target) || !uuid.test(id)) return res.status(404).json({ error: 'Không tìm thấy quảng cáo.' });
  const { data, error } = await supabaseAdmin.rpc('record_advertisement_click', { p_ad_id: id, p_target: target });
  if (error) throw new Error('Không mở được liên kết quảng cáo.', { cause: error });
  if (!data) return res.status(404).json({ error: 'Quảng cáo đã ngừng hiển thị.' });
  return res.redirect(302, data);
}));

publicAds.get('/:page', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { page } = req.params;
  if (!isAdPage(page)) return res.status(404).json({ error: 'Trang không có vị trí quảng cáo.' });
  const [ads, settings] = await Promise.all([listAds(page), readSettings()]);
  if (settings.error && !missingTable(settings.error.code)) {
    throw new Error('Không tải được cấu hình quảng cáo.', { cause: settings.error });
  }
  return res.json({ ...selectAds(ads, page, Date.now()), sideSize: settings.data?.side_size ?? 'medium' });
}));

adminAds.use(requireAuth);
adminAds.use(asyncHandler(async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const { data, error } = await supabaseAdmin.from('profiles')
    .select('role').eq('id', req.user.id).maybeSingle();
  if (error) throw new Error('Không xác minh được quyền quản trị.', { cause: error });
  if (data?.role !== UserRole.ADMIN) {
    return res.status(403).json({ error: 'Bạn cần quyền quản trị để quản lý quảng cáo.' });
  }
  next();
}));

adminAds.get('/', asyncHandler(async (_req, res) => res.json(await listAds())));

adminAds.get('/settings', asyncHandler(async (_req, res) => {
  const { data, error } = await readSettings();
  if (error && missingTable(error.code)) return res.status(503).json({ error: migrationMessage });
  if (error) throw new Error('Không tải được cấu hình quảng cáo.', { cause: error });
  return res.json(data);
}));

adminAds.patch('/settings', asyncHandler(async (req, res) => {
  const size = req.body?.side_size;
  if (!AD_SIZES.some(option => option === size)) return res.status(400).json({ error: 'Kích thước không hợp lệ.' });
  const { data, error } = await supabaseAdmin.from(settingsTable).update({ side_size: size })
    .eq('id', true).select('side_size').single();
  if (error && missingTable(error.code)) return res.status(503).json({ error: migrationMessage });
  if (error) throw new Error('Không lưu được cấu hình quảng cáo.', { cause: error });
  return res.json(data);
}));

adminAds.get('/stats', asyncHandler(async (req, res) => {
  const { from, to, bucket } = resolveDateRange(req.query.range as string);
  const lastDay = formatVNLocalDate(to);
  const [year, month] = lastDay.split('-').map(Number);
  const periodStart = new Date(bucket === 'month'
    ? Date.UTC(year, month - 12, 1) - 7 * 3600_000
    : Date.parse(from) + 86_400_000).toISOString();
  const { data, error } = await supabaseAdmin.from('advertisement_daily_clicks').select('day,click_count')
    .gte('day', formatVNLocalDate(periodStart)).lte('day', lastDay);
  if (error && missingTable(error.code)) return res.status(503).json({ error: migrationMessage });
  if (error) throw new Error('Không tải được biểu đồ lượt bấm.', { cause: error });
  const totals = new Map<string, number>();
  for (const { day, click_count } of data) {
    const key = bucket === 'month' ? day.slice(0, 7) : day;
    totals.set(key, (totals.get(key) ?? 0) + Number(click_count));
  }
  return res.json({ bucket, series: generateDateBuckets(periodStart, to, bucket).map(
    date => ({ date, value: totals.get(date) ?? 0 })
  ) });
}));

async function uploadAdImage(image: NonNullable<ReturnType<typeof parseAdImage>>) {
  const bucket = supabaseAdmin.storage.from('advertisement-images');
  const path = `${randomUUID()}.${image.ext}`;
  const { error } = await bucket.upload(path, image.bytes, { contentType: image.contentType, cacheControl: '86400' });
  if (error) throw new Error('Không tải được ảnh quảng cáo.', { cause: error });
  return bucket.getPublicUrl(path).data.publicUrl;
}

adminAds.post('/', asyncHandler(async (req, res) => {
  const input = validateAd(req.body);
  if ('error' in input) return res.status(400).json(input);
  const image = parseAdImage(req.body.image_base64);
  if (req.body.image_base64 != null && !image) {
    return res.status(400).json({ error: 'Chọn ảnh JPG, PNG hoặc WebP tối đa 3 MB.' });
  }
  if (image) input.value.image_url = await uploadAdImage(image);
  const { data, error } = await supabaseAdmin.from(table).insert(input.value).select(fields).single();
  if (error) throw new Error('Không tạo được quảng cáo.', { cause: error });
  return res.status(201).json(data);
}));

adminAds.put('/:id', asyncHandler(async (req, res) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Mã quảng cáo không hợp lệ.' });
  const input = validateAd(req.body);
  if ('error' in input) return res.status(400).json(input);
  const image = parseAdImage(req.body.image_base64);
  if (req.body.image_base64 != null && !image) {
    return res.status(400).json({ error: 'Chọn ảnh JPG, PNG hoặc WebP tối đa 3 MB.' });
  }
  if (image) input.value.image_url = await uploadAdImage(image);
  const { data, error } = await supabaseAdmin.from(table)
    .update(input.value).eq('id', req.params.id).select(fields).maybeSingle();
  if (error) throw new Error('Không cập nhật được quảng cáo.', { cause: error });
  if (!data) return res.status(404).json({ error: 'Không tìm thấy quảng cáo.' });
  return res.json(data);
}));

adminAds.patch('/:id/position', asyncHandler(async (req, res) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Mã quảng cáo không hợp lệ.' });
  const { target, size } = req.body ?? {};
  if (!isAdTarget(target) || (size !== null && !AD_SIZES.some(value => value === size))) {
    return res.status(400).json({ error: 'Vị trí hoặc kích thước không hợp lệ.' });
  }

  const current = await supabaseAdmin.from(table).select('targets').eq('id', req.params.id).maybeSingle();
  if (current.error) throw new Error('Không tải được vị trí quảng cáo.', { cause: current.error });
  if (!current.data) return res.status(404).json({ error: 'Không tìm thấy quảng cáo.' });
  const targets = { ...current.data.targets };
  if (size === null) delete targets[target];
  else targets[target] = target === 'trips_top' ? size : 'medium';
  if (!Object.keys(targets).length) {
    return res.status(400).json({ error: 'Hãy chọn thêm vị trí trước khi bỏ vị trí cuối cùng.' });
  }

  const { data, error } = await supabaseAdmin.from(table).update({ targets }).eq('id', req.params.id)
    .eq('targets', JSON.stringify(current.data.targets)).select('targets').maybeSingle();
  if (error) throw new Error('Không cập nhật được vị trí quảng cáo.', { cause: error });
  if (!data) return res.status(409).json({ error: 'Vị trí vừa được thay đổi. Vui lòng thử lại.' });
  return res.json(data);
}));

adminAds.delete('/:id', asyncHandler(async (req, res) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Mã quảng cáo không hợp lệ.' });
  const { data, error } = await supabaseAdmin.from(table)
    .delete().eq('id', req.params.id).select('id').maybeSingle();
  if (error) throw new Error('Không xóa được quảng cáo.', { cause: error });
  if (!data) return res.status(404).json({ error: 'Không tìm thấy quảng cáo.' });
  return res.status(204).end();
}));

export { publicAds, adminAds };
