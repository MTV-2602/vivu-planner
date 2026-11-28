import React, { useState } from 'react';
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
  seats: { id: string; email: string; accepted: boolean }[];
  invitations: { id: string; ownerName?: string; expiresAt: string }[];
};
type FamilyAction = { action: 'invite' | 'remove' | 'accept' | 'decline' | 'leave'; email?: string; seatId?: string };

const dateFormatter = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh' });

export default function AnnualFamilyModal({ visible, onClose, onBuy }: {
  visible: boolean; onClose: () => void; onBuy: () => void;
}) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const client = useQueryClient();
  const familyKey = ['annual-pro-family'];
  const state = useQuery({
    queryKey: familyKey,
    enabled: visible,
    queryFn: async () => (await api.get<Family>('/payment/pro-family')).data,
  });
  const change = useMutation({
    mutationFn: async (input: FamilyAction) => api.post('/payment/pro-family', input),
    onSuccess: async (_response, input) => {
      if (input.action === 'invite') setEmail('');
      await Promise.all([
        client.invalidateQueries({ queryKey: familyKey }),
        client.invalidateQueries({ queryKey: PAYMENT_STATUS_QUERY_KEY }),
      ]);
    },
    onError: (cause) => setError(parseErrorMessage(cause, 'Không lưu được thay đổi.')),
  });
  const apply = (input: FamilyAction) => {
    setError('');
    change.mutate(input);
  };
  const family = state.data;
  const hasActiveFamily = Boolean(family?.expiresAt && Date.parse(family.expiresAt) > Date.now());
  const inviteLink = getSiteOrigin() + APP_ROUTES.TRIPS + '?annual_family=1';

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
            {state.isError && <FamilyButton label="Thử tải lại nhóm" onPress={() => { void state.refetch(); }} />}
            {family?.expiresAt && (
              <Text className="text-sm text-brand-textSoft">
                {hasActiveFamily ? 'Pro không giới hạn đến' : 'Gói đã hết hạn ngày'} {dateFormatter.format(new Date(family.expiresAt))}
              </Text>
            )}
            {family?.role === 'owner' && (
              <>
                <FamilyButton label="Gia hạn gói Gia Đình" onPress={onBuy} />
                <Text className="text-sm font-bold text-brand-text">Thành viên ({1 + family.seats.length}/4 gồm chủ nhóm)</Text>
                {family.seats.map((seat) => (
                  <View key={seat.id} className="flex-row justify-between items-center gap-3 rounded-lg bg-brand-bg p-3">
                    <View className="flex-1">
                      <Text className="text-sm font-semibold text-brand-text">{seat.email}</Text>
                      <Text className="text-xs text-brand-textSoft">{seat.accepted ? 'Đã tham gia' : 'Chờ xác nhận'}</Text>
                    </View>
                    <FamilyButton label={seat.accepted ? 'Gỡ' : 'Hủy mời'} disabled={change.isPending} onPress={() => apply({ action: 'remove', seatId: seat.id })} />
                  </View>
                ))}
                {hasActiveFamily && family.seats.length < 3 && (
                  <View className="gap-2">
                    <TextInput value={email} onChangeText={setEmail} placeholder="Email tài khoản ViVu" accessibilityLabel="Email tài khoản ViVu"
                      autoCapitalize="none" keyboardType="email-address" maxLength={254}
                      className="rounded-xl border border-brand-line px-3 py-2 text-sm text-brand-text" />
                    <FamilyButton label="Mời thành viên" disabled={change.isPending || !email.trim()} onPress={() => apply({ action: 'invite', email: email.trim() })} />
                  </View>
                )}
                {hasActiveFamily && family.seats.some((seat) => !seat.accepted) && (
                  <FamilyButton label="Chia sẻ liên kết tham gia" onPress={async () => {
                    try {
                      if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(inviteLink);
                      else await Share.share({ message: inviteLink });
                    } catch { setError('Không thể chia sẻ liên kết. Người nhận có thể mở mục Nhóm Pro trong ViVu.'); }
                  }} />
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
                  <FamilyButton label="Chấp nhận" disabled={change.isPending || hasActiveFamily} onPress={() => apply({ action: 'accept', seatId: invitation.id })} />
                  <FamilyButton label="Từ chối" disabled={change.isPending} onPress={() => apply({ action: 'decline', seatId: invitation.id })} />
                </View>
              </View>
            ))}
            {family && !family.role && !family.invitations?.length && (
              <>
                <Text className="text-sm text-brand-textSoft">Gói năm cho chủ nhóm và tối đa 3 thành viên. Mỗi người lập chuyến Pro bằng tài khoản riêng.</Text>
                <FamilyButton label="Xem gói năm" onPress={onBuy} />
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
