import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Share, Text, TextInput, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Users, X } from 'lucide-react-native';
import { APP_ROUTES, BRAND_COLORS, getSiteOrigin } from '../constants';
import { PAYMENT_STATUS_QUERY_KEY } from '../hooks/usePaymentStatus';
import { api } from '../lib/api';
import { parseErrorMessage } from '../lib/error';

type Family = {
  role: 'owner' | 'member' | null;
  expiresAt: string | null;
  ownerName?: string | null;
  planId?: string | null;
  hasIndividualPro?: boolean;
  needsActivation?: boolean;
  seats: { id: string; email: string | null; code?: string | null; accepted: boolean }[];
  invitations: { id: string; ownerName?: string; expiresAt: string }[];
};
type FamilyAction = { action: 'invite' | 'remove' | 'accept' | 'decline' | 'leave' | 'join_code'; email?: string; seatId?: string; code?: string };

const dateFormatter = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh' });

export default function AnnualFamilyModal({ visible, onClose, onBuy, inviteCode, userId }: {
  visible: boolean; onClose: () => void; onBuy: (planId?: string) => void; inviteCode?: string; userId?: string;
}) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (visible) {
      setCode(inviteCode ?? '');
      setCopied('');
      setError('');
    }
  }, [visible, inviteCode]);
  const client = useQueryClient();
  const familyKey = ['annual-pro-family', userId];
  const state = useQuery({
    queryKey: familyKey,
    enabled: visible && Boolean(userId),
    retry: false,
    queryFn: async () => (await api.get<Family>('/payment/pro-family', { timeout: 8000 })).data,
  });
  const refreshFamily = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: familyKey }),
      client.invalidateQueries({ queryKey: PAYMENT_STATUS_QUERY_KEY }),
    ]);
  };
  const recover = useMutation({
    mutationFn: async () => api.post('/payment/pro-family/recover', {}, { timeout: 30000 }),
    onSettled: refreshFamily,
    onError: (cause) => setError(parseErrorMessage(cause, 'Không đối soát được đơn. Vui lòng thử lại.')),
  });
  const change = useMutation({
    mutationFn: async (input: FamilyAction) => api.post('/payment/pro-family', input),
    onSuccess: async (_response, input) => {
      if (input.action === 'invite') setEmail('');
      if (input.action === 'join_code') setCode('');
      await refreshFamily();
    },
    onError: (cause) => setError(parseErrorMessage(cause, 'Không lưu được thay đổi.')),
  });
  const apply = (input: FamilyAction) => {
    setError('');
    change.mutate(input);
  };
  const family = state.data;
  const hasActiveFamily = Boolean(family?.expiresAt && Date.parse(family.expiresAt) > Date.now());
  const cleanedCode = code.toUpperCase().match(/GD-[A-F0-9]{16}/)?.[0];
  const copyInvite = async (invite: string) => {
    const link = getSiteOrigin() + APP_ROUTES.TRIPS + '?family_code=' + encodeURIComponent(invite);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(link);
        setCopied(invite);
      } else await Share.share({ message: link });
    } catch { setError('Không sao chép được link. Bạn có thể chia sẻ mã hiển thị trên màn hình.'); }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 bg-black/50 justify-center items-center px-4">
        <View className="w-full max-w-lg rounded-2xl bg-white p-5 gap-4" style={{ maxHeight: '88%' }}>
          <View className="flex-row justify-between items-center gap-3">
            <View className="flex-row items-center gap-2">
              <Users size={20} color={BRAND_COLORS.primary} />
              <Text className="font-display text-lg font-extrabold text-brand-primary">Nhóm ViVu Pro</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Đóng nhóm Pro" onPress={onClose} className="p-2"><X size={18} /></Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }}>
            {state.isLoading && <Text>Đang tải nhóm Pro…</Text>}
            {state.isError && <>
              <Text accessibilityRole="alert" className="text-sm text-brand-danger">{parseErrorMessage(state.error, 'Không tải được nhóm Pro.')}</Text>
              <FamilyButton label="Thử tải lại nhóm" onPress={() => { void state.refetch(); }} />
            </>}
            {family?.needsActivation && (
              <View className="gap-2 rounded-lg bg-brand-bg p-3">
                <Text className="text-sm text-brand-text">Có đơn Gia Đình cũ đang chờ đối soát. Khi xác nhận đã thanh toán, ViVu sẽ kích hoạt gói và thay thế quyền Pro cá nhân đang còn.</Text>
                <FamilyButton label={recover.isPending ? 'Đang đối soát…' : 'Đối soát đơn Gia Đình'}
                  disabled={recover.isPending} onPress={() => { setError(''); recover.mutate(); }} />
              </View>
            )}
            {family?.expiresAt && (
              <Text className="text-sm text-brand-textSoft">
                {hasActiveFamily ? 'Pro không giới hạn đến' : 'Gói đã hết hạn ngày'} {dateFormatter.format(new Date(family.expiresAt))}
              </Text>
            )}
            {family?.role === 'owner' && (
              <>
                <FamilyButton label="Gia hạn gói Gia Đình" onPress={() => onBuy(family.planId ?? undefined)} />
                <Text className="text-sm font-bold text-brand-text">Thành viên ({1 + family.seats.length}/4 gồm chủ nhóm)</Text>
                {family.seats.map((seat) => (
                  <View key={seat.id} className="flex-row justify-between items-center gap-3 rounded-lg bg-brand-bg p-3">
                    <View className="flex-1">
                      <Text className="text-sm font-semibold text-brand-text">{seat.email || 'Lời mời qua mã'}</Text>
                      <Text className="text-xs text-brand-textSoft">{seat.accepted ? 'Đã tham gia' : 'Chờ xác nhận'}</Text>
                      {seat.code && <Text selectable className="text-xs font-bold text-brand-primary">{seat.code}</Text>}
                      {seat.code && <FamilyButton label={copied === seat.code ? 'Đã sao chép link' : 'Sao chép link mời'}
                        onPress={() => { void copyInvite(seat.code!); }} />}
                    </View>
                    <FamilyButton label={seat.accepted ? 'Gỡ' : 'Hủy mời'} disabled={change.isPending} onPress={() => apply({ action: 'remove', seatId: seat.id })} />
                  </View>
                ))}
                {hasActiveFamily && family.seats.length < 3 && (
                  <View className="gap-2">
                    <TextInput value={email} onChangeText={setEmail} placeholder="Email người nhận (tùy chọn)" accessibilityLabel="Email người nhận (tùy chọn)"
                      autoCapitalize="none" keyboardType="email-address" maxLength={254}
                      className="rounded-xl border border-brand-line px-3 py-2 text-sm text-brand-text" />
                    <FamilyButton label="Tạo mã mời" disabled={change.isPending} onPress={() => apply({ action: 'invite', email: email.trim() || undefined })} />
                  </View>
                )}

              </>
            )}
            {family?.role === 'member' && (
              <>
                <Text className="text-sm text-brand-text">Thành viên nhóm của {family.ownerName || 'chủ gói'}</Text>
                <FamilyButton label="Rời nhóm Pro" disabled={change.isPending} onPress={() => apply({ action: 'leave' })} />
              </>
            )}
            {family?.invitations?.map((invitation) => (
              <View key={invitation.id} className="rounded-xl bg-brand-bg p-3 gap-2">
                <Text className="text-sm font-bold text-brand-text">{invitation.ownerName || 'Chủ gói'} đã mời bạn vào nhóm Pro</Text>
                <View className="flex-row flex-wrap gap-2">
                  <FamilyButton label="Chấp nhận" disabled={change.isPending || hasActiveFamily || family.hasIndividualPro} onPress={() => apply({ action: 'accept', seatId: invitation.id })} />
                  <FamilyButton label="Từ chối" disabled={change.isPending} onPress={() => apply({ action: 'decline', seatId: invitation.id })} />
                </View>
              </View>
            ))}
            {family && !hasActiveFamily && (
              <>
                {family.hasIndividualPro ? (
                  <Text className="text-sm text-brand-textSoft">Tài khoản còn quyền Pro cá nhân. Sau khi dùng hết, bạn có thể tham gia nhóm khác. Bạn cũng có thể mua gói Gia Đình để thay thế gói cá nhân.</Text>
                ) : (
                  <View className="gap-2">
                    <TextInput value={code} onChangeText={setCode} placeholder="Nhập mã hoặc dán link mời" accessibilityLabel="Mã mời Gia Đình"
                      autoCapitalize="none" maxLength={260} className="rounded-xl border border-brand-line px-3 py-2 text-sm text-brand-text" />
                    <FamilyButton label="Tham gia nhóm" disabled={change.isPending || !cleanedCode}
                      onPress={() => apply({ action: 'join_code', code: cleanedCode })} />
                  </View>
                )}
                {!family.role && <FamilyButton label="Mua gói Gia Đình" onPress={() => onBuy()} />}
              </>
            )}
            {!!error && <Text accessibilityRole="alert" className="text-sm text-brand-danger">{error}</Text>}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function FamilyButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      className="self-start rounded-lg bg-brand-primary px-3 py-2" style={{ opacity: disabled ? 0.5 : 1 }}>
      <Text className="text-xs font-bold text-white">{label}</Text>
    </Pressable>
  );
}
