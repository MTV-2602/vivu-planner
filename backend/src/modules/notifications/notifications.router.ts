import { Router } from 'express';
import { supabaseAdmin } from '../../config/supabase';
import { UserRole } from '../../constants';
import { requireAuth } from '../../middleware/requireAuth';
import { asyncHandler } from '../../utils/asyncHandler';

const inbox = Router();
const announcements = Router();
const table = 'app_notifications';
const fields = 'id,title,body,published_at,created_at';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

inbox.use(requireAuth);
inbox.get('/', asyncHandler(async (req, res) => {
  const offset = Number(req.query.offset ?? 0);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) {
    return res.status(400).json({ error: 'Trang thông báo không hợp lệ.' });
  }
  const { data, error } = await supabaseAdmin.rpc('get_app_notifications', {
    p_user_id: req.user.id, p_offset: offset,
  });
  if (error) throw new Error('Không tải được thông báo.', { cause: error });
  return res.set('Cache-Control', 'no-store').json(data);
}));

inbox.post('/read', asyncHandler(async (req, res) => {
  const id = req.body?.id;
  if (id !== null && (typeof id !== 'string' || !uuid.test(id))) {
    return res.status(400).json({ error: 'Mã thông báo không hợp lệ.' });
  }
  const { error } = await supabaseAdmin.rpc('read_app_notifications', {
    p_user_id: req.user.id, p_id: id,
  });
  if (error) throw new Error('Không đánh dấu được thông báo.', { cause: error });
  return res.status(204).end();
}));

announcements.use(requireAuth);
announcements.use(asyncHandler(async (req, res, next) => {
  const { data, error } = await supabaseAdmin.from('profiles').select('role').eq('id', req.user.id).maybeSingle();
  if (error) throw new Error('Không xác minh được quyền quản trị.', { cause: error });
  if (data?.role !== UserRole.ADMIN) return res.status(403).json({ error: 'Bạn cần quyền quản trị.' });
  res.set('Cache-Control', 'no-store');
  next();
}));

announcements.get('/', asyncHandler(async (_req, res) => {
  const { data, error } = await supabaseAdmin.from(table).select(fields).eq('kind', 'announcement')
    .order('created_at', { ascending: false });
  if (error) throw new Error('Không tải được thông báo hệ thống.', { cause: error });
  return res.json(data);
}));

function validateAnnouncement(body: unknown) {
  if (!body || typeof body !== 'object') return null;
  const input = body as Record<string, unknown>;
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const content = typeof input.body === 'string' ? input.body.trim() : '';
  if (!title || title.length > 120 || !content || content.length > 2000 || typeof input.published !== 'boolean') return null;
  return { title, body: content, published: input.published };
}

announcements.post('/', asyncHandler(async (req, res) => {
  const input = validateAnnouncement(req.body);
  if (!input) return res.status(400).json({ error: 'Nhập tiêu đề tối đa 120 ký tự và nội dung tối đa 2.000 ký tự.' });
  const { data, error } = await supabaseAdmin.from(table).insert({
    kind: 'announcement', title: input.title, body: input.body,
    published_at: input.published ? new Date().toISOString() : null,
  }).select(fields).single();
  if (error) throw new Error('Không tạo được thông báo.', { cause: error });
  return res.status(201).json(data);
}));

announcements.put('/:id', asyncHandler(async (req, res) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Mã thông báo không hợp lệ.' });
  const input = validateAnnouncement(req.body);
  if (!input) return res.status(400).json({ error: 'Nhập tiêu đề tối đa 120 ký tự và nội dung tối đa 2.000 ký tự.' });
  const current = await supabaseAdmin.from(table).select('published_at')
    .eq('kind', 'announcement').eq('id', req.params.id).maybeSingle();
  if (current.error) throw new Error('Không tải được thông báo.', { cause: current.error });
  if (!current.data) return res.status(404).json({ error: 'Không tìm thấy thông báo.' });
  const { data, error } = await supabaseAdmin.from(table).update({
    title: input.title, body: input.body,
    published_at: input.published ? current.data.published_at ?? new Date().toISOString() : null,
  }).eq('kind', 'announcement').eq('id', req.params.id).select(fields).maybeSingle();
  if (error) throw new Error('Không cập nhật được thông báo.', { cause: error });
  if (!data) return res.status(404).json({ error: 'Không tìm thấy thông báo.' });
  return res.json(data);
}));

announcements.delete('/:id', asyncHandler(async (req, res) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Mã thông báo không hợp lệ.' });
  const { data, error } = await supabaseAdmin.from(table).delete()
    .eq('kind', 'announcement').eq('id', req.params.id).select('id').maybeSingle();
  if (error) throw new Error('Không xóa được thông báo.', { cause: error });
  if (!data) return res.status(404).json({ error: 'Không tìm thấy thông báo.' });
  return res.status(204).end();
}));

export { announcements, inbox };
