import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Modal, View, Text, TouchableOpacity, FlatList,
  ActivityIndicator, StyleSheet, Platform, ScrollView, Share,
} from 'react-native';
import notify from '../lib/notify';
import { X, Users, Crown, Clock, Trash2, Link, RefreshCw } from 'lucide-react-native';
import { api } from '../lib/api';
import { getSiteOrigin } from '../constants';

interface Collaborator {
  id: string;
  user_id: string | null;
  display_name: string | null;
  avatar_url: string | null;
  role: string;
  accepted_at: string | null;
  is_pending: boolean;
  invite_token?: string;
  invite_code?: string;
}

interface Owner {
  user_id: string;
  display_name: string | null;
  avatar_url: string | null;
  is_premium: boolean;
}

const isValidVivuCode = (code: any): boolean => typeof code === 'string' && /^VIVU-[0-9A-Z]{3,}$/i.test(code.trim());

interface ShareTripModalProps {
  visible: boolean;
  onClose: () => void;
  tripId: string;
  tripTitle: string;
  isOwner: boolean;
  currentUserId?: string;
  onMemberKicked?: () => void;
}

export default function ShareTripModal({
  visible, onClose, tripId, tripTitle, isOwner, currentUserId, onMemberKicked,
}: ShareTripModalProps) {
  const [owner, setOwner] = useState<Owner | null>(null);
  const [members, setMembers] = useState<Collaborator[]>([]);
  const [totalCount, setTotalCount] = useState(1);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [kicking, setKicking] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{type: 'kick'|'leave', targetId?: string, targetName?: string} | null>(null);

  const getOrigin = () => getSiteOrigin();

  const handleCreateInvite = useCallback(async (isSilent?: any) => {
    const silent = isSilent === true;
    if (!silent) setCreating(true);
    try {
      const res = await api.post(`/trips/${tripId}/collaborators`);
      const data = res.data;
      const rawCode = data.invite_code || data.invite_token;
      const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : null;
      setInviteToken(code || null);
      const webUrl = code ? `${getOrigin()}/join/${code}` : '';
      setInviteUrl(Platform.OS === 'web' ? webUrl : (data.invite_url || (code ? `vivuplanner://join/${code}` : '')));
      return code;
    } catch (e: any) {
      console.error('handleCreateInvite error:', e);
      if (!silent) {
        const msg = e?.response?.data?.error || 'Không thể tạo mã mời';
        notify.error(msg);
      }
      return null;
    } finally {
      if (!silent) setCreating(false);
    }
  }, [tripId]);

  // Chỉ tự tạo mã ngầm tối đa 1 lần cho mỗi lần mở modal (mỗi POST sinh một mã mới → tránh spam mã)
  const autoCreateAttemptedRef = useRef(false);

  const fetchCollaborators = useCallback(async () => {
    if (!tripId) return;
    setLoading(true);
    try {
      const res = await api.get(`/trips/${tripId}/collaborators`);
      const data = res.data;
      setOwner(data.owner || null);
      setMembers(data.members || []);
      setTotalCount(data.total_count || 1);

      // Ưu tiên lấy data.invite_code
      const activeCode = data.invite_code || data.invite_token || (data.members?.find((m: any) => m.is_pending && (m.invite_code || m.invite_token))?.invite_code || data.members?.find((m: any) => m.is_pending && m.invite_token)?.invite_token);

      if (isValidVivuCode(activeCode)) {
        const formattedCode = activeCode.trim().toUpperCase();
        setInviteToken(formattedCode);
        const webUrl = `${getOrigin()}/join/${formattedCode}`;
        setInviteUrl(Platform.OS === 'web' ? webUrl : (data.invite_url || `vivuplanner://join/${formattedCode}`));
      } else if (isOwner && !autoCreateAttemptedRef.current) {
        // Chưa có mã VIVU hợp lệ (ví dụ chuyến cũ chỉ có token hex): tạo ngầm 1 mã mới, chỉ 1 lần mỗi lần mở modal
        autoCreateAttemptedRef.current = true;
        await handleCreateInvite(true);
      }
    } catch (e) {
      console.error('fetchCollaborators error:', e);
    } finally {
      setLoading(false);
    }
  }, [tripId, isOwner, handleCreateInvite]);

  useEffect(() => {
    if (visible && tripId) {
      setInviteUrl(null);
      setInviteToken(null);
      autoCreateAttemptedRef.current = false;
      fetchCollaborators();
    }
  }, [visible, tripId, fetchCollaborators]);

  const handleCopy = async () => {
    if (!inviteUrl) return;
    const cleanCode = inviteToken ? inviteToken.trim().toUpperCase() : '';
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(inviteUrl);
      } else {
        const webUrl = cleanCode ? `${getOrigin()}/join/${cleanCode}` : inviteUrl;
        const shareMessage = `Mời bạn cùng tham gia chuyến đi "${tripTitle}" trên ViVu Planner!\n\nMã tham gia: ${cleanCode}\nHoặc mở link: ${webUrl}`;
        await Share.share({
          message: shareMessage,
          title: `Mời tham gia chuyến đi - ${tripTitle}`,
          url: webUrl,
        });
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      console.error('handleCopy error:', e);
    }
  };

  const handleCopyCode = async () => {
    if (!inviteToken) return;
    const cleanCode = inviteToken.trim().toUpperCase();
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(cleanCode);
      } else {
        const webUrl = cleanCode ? `${getOrigin()}/join/${cleanCode}` : (inviteUrl || '');
        const shareMessage = `Mời bạn cùng tham gia chuyến đi "${tripTitle}" trên ViVu Planner!\n\nMã tham gia: ${cleanCode}\nHoặc mở link: ${webUrl}`;
        await Share.share({
          message: shareMessage,
          title: `Mã tham gia chuyến đi - ${tripTitle}`,
        });
      }
      setCodeCopied(true);
      setTimeout(() => setCodeCopied(false), 2000);
    } catch (e) {
      console.error('handleCopyCode error:', e);
    }
  };

  const handleConfirm = async () => {
    if (!confirmAction) return;
    const { type, targetId } = confirmAction;
    if (type === 'kick') {
      if (!targetId) return;
      setKicking(targetId);
      try {
        await api.delete(`/trips/${tripId}/collaborators/${targetId}`);
        await fetchCollaborators();
        onMemberKicked?.();
      } catch (e: any) {
        const msg = e?.response?.data?.error || 'Không thể xóa thành viên';
        notify.error(msg);
      } finally {
        setKicking(null);
      }
    } else if (type === 'leave') {
      if (!currentUserId) return;
      try {
        await api.delete(`/trips/${tripId}/collaborators/${currentUserId}`);
        onClose();
      } catch (e: any) {
        const msg = e?.response?.data?.error || 'Không thể rời nhóm';
        notify.error(msg);
      }
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity
          style={StyleSheet.absoluteFill}
          activeOpacity={1}
          onPress={onClose}
        />
        <View style={styles.card}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <Users size={20} color="#0f4c5c" />
              <Text style={styles.headerTitle}>Chia sẻ lịch trình</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel="Đóng chia sẻ lịch trình">
              <X size={18} color="#6B7280" />
            </TouchableOpacity>
          </View>

          <Text style={styles.tripTitle} numberOfLines={1}>{tripTitle}</Text>

          {loading ? (
            <ActivityIndicator size="large" color="#0c77b0" style={{ marginVertical: 40 }} />
          ) : (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 10 }}>
              {/* Invite Link & Code Section — chỉ owner */}
              {isOwner && (
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Link size={14} color="#0f4c5c" />
                    <Text style={styles.sectionTitle}>Mã và Link tham gia</Text>
                    <Text style={styles.expireNote}>(hết hạn sau 30 ngày)</Text>
                  </View>

                  {/* Khung Mã tham gia */}
                  {inviteToken ? (
                    <View style={styles.codeBox}>
                      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 156, minWidth: 0 }}>
                        <Text style={styles.codeLabel}>MÃ THAM GIA</Text>
                        <Text style={styles.codeText} selectable>
                          {inviteToken.toUpperCase()}
                        </Text>
                      </View>
                      <TouchableOpacity
                        testID="btn-copy-invite-code"
                        onPress={handleCopyCode}
                        style={styles.copyCodeBtn}
                        activeOpacity={0.8}
                      >
                        <Text style={styles.copyCodeBtnText}>
                          {codeCopied ? '✓ Đã chép' : '📋 Copy mã'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : null}

                  {/* Khung Link mời */}
                  {inviteUrl ? (
                    <View style={styles.linkBox}>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text style={styles.linkLabel}>Link mời:</Text>
                        <Text style={styles.linkText} numberOfLines={1} ellipsizeMode="middle">
                          {inviteUrl}
                        </Text>
                      </View>
                      <TouchableOpacity
                        testID="btn-copy-invite-link"
                        onPress={handleCopy}
                        style={styles.copyBtn}
                        activeOpacity={0.8}
                      >
                        <Text style={styles.copyBtnText}>{copied ? '✓ Đã chép' : '📋 Copy link'}</Text>
                      </TouchableOpacity>
                    </View>
                  ) : null}

                  <TouchableOpacity
                    testID="btn-create-new-code"
                    onPress={() => handleCreateInvite(false)}
                    disabled={creating || totalCount >= 5}
                    style={[styles.createBtn, (creating || totalCount >= 5) && styles.createBtnDisabled]}
                  >
                    {creating ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <>
                        <RefreshCw size={14} color="#fff" />
                        <Text style={styles.createBtnText}>
                          {inviteToken || inviteUrl ? '🔄 Tạo mã mới' : '✨ Tạo mã tham gia'}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                  {totalCount >= 5 && (
                    <Text style={styles.maxNote}>⚠️ Đã đủ 5 thành viên tối đa</Text>
                  )}
                </View>
              )}

              {/* Members List */}
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>Thành viên ({totalCount}/5)</Text>
                </View>

                {/* Owner */}
                {owner && (
                  <View style={styles.memberRow}>
                    <View style={styles.avatarCircle}>
                      <Text style={styles.avatarInitial}>
                        {(owner.display_name || '?')[0].toUpperCase()}
                      </Text>
                    </View>
                    <View style={styles.memberInfo}>
                      <Text style={styles.memberName}>{owner.display_name || 'Chủ lịch trình'}</Text>
                      <Text style={styles.memberRole}>Chủ lịch trình</Text>
                    </View>
                    <View style={styles.ownerBadge}>
                      <Crown size={12} color="#B45309" />
                      <Text style={styles.ownerBadgeText}>Chủ</Text>
                    </View>
                  </View>
                )}

                {/* Members */}
                {members.filter(m => !m.is_pending && m.accepted_at).map(member => (
                  <View key={member.id} style={styles.memberRow}>
                    <View style={styles.avatarCircle}>
                      <Text style={styles.avatarInitial}>
                        {(member.display_name || '?')[0].toUpperCase()}
                      </Text>
                    </View>
                    <View style={styles.memberInfo}>
                      <Text style={styles.memberName}>{member.display_name || 'Thành viên'}</Text>
                      <Text style={styles.memberRole}>Thành viên</Text>
                    </View>
                    {isOwner && member.user_id && (
                      <TouchableOpacity
                        onPress={() => setConfirmAction({ type: 'kick', targetId: member.user_id!, targetName: member.display_name || 'thành viên' })}
                        disabled={kicking === member.user_id}
                        style={styles.kickBtn}
                      >
                        {kicking === member.user_id
                          ? <ActivityIndicator size="small" color="#EF4444" />
                          : <Trash2 size={14} color="#EF4444" />
                        }
                      </TouchableOpacity>
                    )}
                    {!isOwner && member.user_id === currentUserId && (
                      <TouchableOpacity
                        onPress={() => setConfirmAction({ type: 'leave' })}
                        style={styles.leaveBtn}
                      >
                        <Text style={styles.leaveBtnText}>Rời nhóm</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ))}

                {/* Pending */}
                {members.filter(m => m.is_pending || !m.accepted_at).map(member => (
                  <View key={member.id} style={[styles.memberRow, styles.pendingRow]}>
                    <View style={[styles.avatarCircle, { backgroundColor: '#F3F4F6' }]}>
                      <Clock size={14} color="#9CA3AF" />
                    </View>
                    <View style={styles.memberInfo}>
                      <Text style={styles.memberName}>Đang chờ xác nhận...</Text>
                      <Text style={styles.memberRole}>Chưa tham gia</Text>
                    </View>
                    <View style={styles.pendingBadge}>
                      <Text style={styles.pendingBadgeText}>Chờ</Text>
                    </View>
                  </View>
                ))}
              </View>

              {/* Info note */}
              <View style={styles.infoBox}>
                <Text style={styles.infoText}>
                  ℹ️ Thành viên có thể xem và chỉnh sửa các hoạt động trong lịch trình.
                  Ngân sách chuyến đi chỉ chủ lịch trình mới được chỉnh sửa.
                </Text>
              </View>
            </ScrollView>
          )}

          {confirmAction && (
            <View style={styles.confirmOverlay}>
              <View style={styles.confirmBox}>
                <Text style={styles.confirmTitle}>
                  {confirmAction.type === 'leave' ? 'Rời nhóm?' : `Xóa ${confirmAction.targetName}?`}
                </Text>
                <Text style={styles.confirmMsg}>
                  {confirmAction.type === 'leave' 
                    ? 'Bạn sẽ mất quyền truy cập lịch trình này.' 
                    : 'Thành viên này sẽ mất quyền truy cập.'}
                </Text>
                <View style={styles.confirmBtns}>
                  <TouchableOpacity onPress={() => setConfirmAction(null)} style={styles.confirmCancel}>
                    <Text style={styles.confirmCancelText}>Huỷ</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => { handleConfirm(); setConfirmAction(null); }} style={styles.confirmOk}>
                    <Text style={{ color: '#fff', fontWeight: '600' }}>Xác nhận</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    width: '100%',
    maxWidth: 480,
    maxHeight: '90%',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 10,
    overflow: 'hidden',
    padding: 24,
    position: 'relative' as const,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 },
  headerLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerTitle: { fontSize: 18, fontWeight: '700', color: '#111827', flexShrink: 1 },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tripTitle: { fontSize: 13, color: '#6B7280', marginBottom: 18 },
  section: { marginBottom: 20 },
  sectionHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: '#374151' },
  expireNote: { fontSize: 11, color: '#9CA3AF' },
  linkBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F8F9FA', borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 12, gap: 8 },
  linkLabel: { fontSize: 11, fontWeight: '600', color: '#6B7280', marginBottom: 2 },
  linkText: { fontSize: 12, color: '#374151' },
  copyBtn: { backgroundColor: '#0f4c5c', minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8 },
  copyBtnText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  codeBox: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', backgroundColor: '#F0F9FF', borderWidth: 1.5, borderColor: '#0284C7', borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, marginBottom: 12, gap: 10 },
  codeLabel: { fontSize: 11, fontWeight: '800', color: '#0369A1', marginBottom: 2, letterSpacing: 0.5 },
  codeText: { fontSize: 18, fontWeight: '800', color: '#0f4c5c', letterSpacing: 1 },
  copyCodeBtn: { backgroundColor: '#0c77b0', minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10 },
  copyCodeBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  createBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#0c77b0', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16 },
  createBtnDisabled: { backgroundColor: '#BAE6FD' },
  createBtnText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  maxNote: { marginTop: 6, fontSize: 12, color: '#EF4444', textAlign: 'center' },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F3F4F6' },
  pendingRow: { opacity: 0.6 },
  avatarCircle: { width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(15,76,92,0.12)', alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { color: '#0f4c5c', fontSize: 14, fontWeight: '700' },
  memberInfo: { flex: 1 },
  memberName: { fontSize: 13, fontWeight: '600', color: '#111827' },
  memberRole: { fontSize: 11, color: '#9CA3AF' },
  ownerBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#F59E0B', borderRadius: 6, paddingVertical: 2, paddingHorizontal: 6 },
  ownerBadgeText: { fontSize: 10, color: '#B45309', fontWeight: '700' },
  kickBtn: { padding: 8 },
  leaveBtn: { paddingVertical: 4, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: '#EF4444' },
  leaveBtnText: { fontSize: 11, color: '#EF4444', fontWeight: '600' },
  pendingBadge: { backgroundColor: '#FEF3C7', borderRadius: 6, paddingVertical: 2, paddingHorizontal: 6 },
  pendingBadgeText: { fontSize: 10, color: '#92400E', fontWeight: '600' },
  infoBox: { backgroundColor: '#F0FDF4', borderWidth: 1, borderColor: '#DCFCE7', borderRadius: 10, padding: 12 },
  infoText: { fontSize: 12, color: '#166534', lineHeight: 18 },
  confirmOverlay: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.5)',
    zIndex: 9999,
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmBox: {
    backgroundColor: 'white',
    borderRadius: 16,
    padding: 24,
    width: 300,
    maxWidth: '90%',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 8,
  },
  confirmTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
    marginBottom: 8,
  },
  confirmMsg: {
    fontSize: 13,
    color: '#4B5563',
    lineHeight: 18,
    marginBottom: 20,
  },
  confirmBtns: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  confirmCancel: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: '#F3F4F6',
  },
  confirmCancelText: {
    color: '#374151',
    fontWeight: '600',
    fontSize: 13,
  },
  confirmOk: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: '#EF4444',
  },
});
