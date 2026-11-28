import { useState, useEffect, useMemo, useRef } from 'react';
import {
  View, Text, Pressable, Modal, ScrollView,
  ActivityIndicator, Platform, Linking, Image,
  useWindowDimensions, Share,
} from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  X, Crown, Sparkles, Check, Clock, AlertTriangle,
  History, ExternalLink, RefreshCw, Copy, CheckCircle2,
  ShieldCheck, CreditCard, Gift, Calendar,
} from 'lucide-react-native';
import { api } from '../lib/api';
import { useRealtimeChannel } from '../lib/realtime';
import { BRAND_COLORS } from '../constants';
import {
  normalizePlans,
  describePlan,
  describeFamilyMemberLimit,
  getPlanBadge,
  getPlanDescription,
  getPlanOriginalPrice,
  formatVND,
  formatWallet,
  PricingPlan,
} from '../lib/plans';
import { usePaymentStatus } from '../hooks/usePaymentStatus';
import { parseErrorMessage } from '../lib/error';

interface PremiumModalProps {
  visible: boolean;
  onClose: () => void;
  onActivated?: () => void;
  onSuccess?: () => void;
  preferredPlanId?: string;
}

interface OrderHistoryItem {
  id: string;
  amount: number;
  plan: string;
  method: string;
  status: string;
  order_code: string;
  created_at: string;
}

export default function PremiumModal({ visible, onClose, onActivated, onSuccess, preferredPlanId }: PremiumModalProps) {
  const { width } = useWindowDimensions();
  const [activeTab, setActiveTab] = useState<'upgrade' | 'history'>('upgrade');
  const [selectedPlan, setSelectedPlan] = useState<string>('');
  const [replacePersonal, setReplacePersonal] = useState(false);
  const [replacementRequired, setReplacementRequired] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'payos' | 'momo'>('payos');
  const [loading, setLoading] = useState(false);
  const [checkingOrder, setCheckingOrder] = useState(false);
  const [orderData, setOrderData] = useState<any>(null);
  const [activated, setActivated] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [timeLeft, setTimeLeft] = useState(900); // 15 phút đếm ngược (khớp PayOS & MoMo)
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCopy = async (text: string, field: string) => {
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      } else {
        await Share.share({
          message: text,
          title: 'Sao chép thông tin thanh toán',
        });
      }
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      setCopiedField(field);
      copiedTimerRef.current = setTimeout(() => {
        setCopiedField(null);
        copiedTimerRef.current = null;
      }, 2000);
    } catch {}
  };

  // Lấy trạng thái gói dịch vụ qua hook chung
  const { data: statusData, refetch: refetchStatus, invalidate: invalidateStatus } = usePaymentStatus(visible);

  const onActivatedRef = useRef(onActivated);
  onActivatedRef.current = onActivated;
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const invalidateStatusRef = useRef(invalidateStatus);
  invalidateStatusRef.current = invalidateStatus;

  // Snapshot credits trước khi tạo đơn để đối soát thay đổi
  const initialSnapshotRef = useRef<{ trips: number; single: number; monthly: number; annualUntil: string | null }>({ trips: 0, single: 0, monthly: 0, annualUntil: null });

  // Lấy danh sách gói cước động từ backend
  const { data: rawPlansData, isLoading: plansLoading, refetch: refetchPlans } = useQuery({
    queryKey: ['paymentPlansModal'],
    queryFn: async () => {
      const res = await api.get('/payment/plans');
      return res.data;
    },
    staleTime: 0,
    refetchOnMount: 'always',
    enabled: visible,
  });

  const plans = useMemo<PricingPlan[]>(() => {
    return normalizePlans(rawPlansData).filter(p => p.is_active !== false && (!statusData?.annualUntil || (statusData.familyRole !== 'member' && p.is_unlimited)));
  }, [rawPlansData, statusData?.annualUntil, statusData?.familyRole]);

  // Dọn timer copy khi unmount
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (visible && preferredPlanId) setSelectedPlan(preferredPlanId);
  }, [visible, preferredPlanId]);

  // Tự động chọn plan đầu tiên nếu chưa chọn hoặc plan đang chọn không tồn tại trong danh sách
  useEffect(() => {
    if (plans.some(plan => plan.id === selectedPlan)) return;
    const fallback = preferredPlanId ? plans.find(plan => plan.is_unlimited) : plans[0];
    if (fallback) setSelectedPlan(fallback.id);
  }, [plans, selectedPlan, preferredPlanId]);

  const selectedPlanObj = useMemo<PricingPlan | null>(() => {
    if (!plans.length) return null;
    return plans.find((p) => p.id === selectedPlan) || (preferredPlanId ? null : plans[0]) || null;
  }, [plans, selectedPlan, preferredPlanId]);

  const needsReplacement = Boolean(selectedPlanObj?.is_unlimited && (statusData?.hasIndividualPro || replacementRequired));
  useEffect(() => {
    setReplacePersonal(false);
    setReplacementRequired(false);
  }, [visible, selectedPlan]);

  // Lắng nghe server broadcast plans_updated trên topic pricing_realtime (qua realtime hub dùng chung)
  useRealtimeChannel(visible ? 'pricing_realtime' : null, {
    onBroadcast: { plans_updated: () => { refetchPlans(); } },
  });

  // Lấy lịch sử giao dịch
  const { data: historyData, isLoading: historyLoading, refetch: refetchHistory } = useQuery<{ success: boolean; orders: OrderHistoryItem[] }>({
    queryKey: ['myOrdersModal'],
    queryFn: async () => {
      const res = await api.get('/payment/my-orders');
      return res.data;
    },
    enabled: visible && activeTab === 'history',
  });

  useEffect(() => {
    if (!visible) {
      setOrderData(null);
      setActivated(false);
      setErrorMessage('');
      setActiveTab('upgrade');
    } else {
      refetchStatus();
      refetchPlans();
    }
  }, [visible, refetchStatus, refetchPlans]);

  // Bộ đếm ngược 15 phút khi có đơn hàng (khớp hạn PayOS)
  useEffect(() => {
    if (!orderData || activated) return;
    setTimeLeft(900);
    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setErrorMessage('Đơn thanh toán đã hết hạn (15 phút). Vui lòng tạo lại đơn mới.');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [orderData, activated]);

  // Polling tự động kiểm tra thanh toán thành công (độc lập hoàn toàn khỏi timer re-render)
  useEffect(() => {
    if (!visible || !orderData || activated) return;
    const targetCode = orderData.orderId || orderData.orderCode;

    let isMounted = true;

    const checkSuccess = async () => {
      try {
        if (targetCode) {
          const checkRes = await api.get(`/payment/check-order/${targetCode}`);
          if (checkRes.data?.paid && isMounted) {
            setActivated(true);
            await invalidateStatusRef.current?.();
            onActivatedRef.current?.();
            onSuccessRef.current?.();
            return true;
          }
        }

        const { data } = await api.get('/payment/status');
        if (isMounted && data) {
          const initial = initialSnapshotRef.current;
          const increased =
            (data.remainingTrips ?? 0) > initial.trips ||
            (data.singleCredits ?? 0) > initial.single ||
            (data.monthlyCredits ?? 0) > initial.monthly ||
            (data.annualUntil && data.annualUntil !== initial.annualUntil) ||
            (data.hasActiveMonthly && !statusData?.hasActiveMonthly);

          if (increased) {
            setActivated(true);
            await invalidateStatusRef.current?.();
            onActivatedRef.current?.();
            onSuccessRef.current?.();
            return true;
          }
        }
      } catch {}
      return false;
    };

    // Kiểm tra ngay khi khởi tạo
    checkSuccess();

    const interval = setInterval(async () => {
      const done = await checkSuccess();
      if (done) clearInterval(interval);
    }, 2000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [visible, orderData?.orderId, orderData?.orderCode, activated]);

  // Lắng nghe Realtime Broadcast sự kiện cập nhật tài khoản (server phát trên cả orderId và orderCode)
  const paymentHandledRef = useRef(false);
  paymentHandledRef.current = activated;
  const listenPayment = Boolean(visible && orderData && !activated);
  const paymentHandlers = {
    onBroadcast: {
      user_updated: async () => {
        // Server phát trên 2 topic → chỉ xử lý lần đầu
        if (paymentHandledRef.current) return;
        paymentHandledRef.current = true;
        setActivated(true);
        await invalidateStatusRef.current?.();
        onActivatedRef.current?.();
        onSuccessRef.current?.();
      },
    },
  };
  useRealtimeChannel(listenPayment && orderData?.orderId ? `payment_order_${orderData.orderId}` : null, paymentHandlers);
  useRealtimeChannel(
    listenPayment && orderData?.orderCode && String(orderData.orderCode) !== String(orderData.orderId)
      ? `payment_order_${orderData.orderCode}`
      : null,
    paymentHandlers
  );

  const handleCreateOrder = async () => {
    if (!selectedPlanObj || (needsReplacement && !replacePersonal)) return;
    setLoading(true);
    setOrderData(null);
    setErrorMessage('');
    try {
      initialSnapshotRef.current = {
        trips: statusData?.remainingTrips ?? 0,
        single: statusData?.singleCredits ?? 0,
        monthly: statusData?.monthlyCredits ?? 0,
        annualUntil: statusData?.annualUntil ?? null,
      };

      const { data } = await api.post('/payment/create-order', {
        method: paymentMethod,
        plan: selectedPlanObj.id,
        replacePersonal,
      });
      setOrderData(data);
    } catch (err: any) {
      if (err.response?.data?.code === 'CONFIRM_REPLACE_PERSONAL') setReplacementRequired(true);
      const msg = parseErrorMessage(err, 'Không thể tạo đơn thanh toán');
      setErrorMessage(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!orderId || checkingOrder) return;
    setCheckingOrder(true);
    try {
      const { data } = await api.post('/payment/cancel-order', { orderId });
      if (data.activated) {
        setActivated(true);
        void invalidateStatus();
      }
      setOrderData(null);
      setErrorMessage('');
    } catch (err) {
      setErrorMessage(parseErrorMessage(err, 'Chưa hủy được đơn thanh toán.'));
    } finally {
      setCheckingOrder(false);
      void refetchHistory();
    }
  };

  const isCurrentPremium = !!statusData?.isPremium;
  const annualUntil = statusData?.annualUntil;
  const compact = width < 640;
  const wallet = formatWallet(statusData);
  const monthlyExpiresAt = statusData?.monthlyUntil ?? statusData?.premiumUntil ?? null;
  const monthlyExpired = Boolean(monthlyExpiresAt && new Date(monthlyExpiresAt).getTime() <= Date.now());
  const monthlyAvailable = monthlyExpiresAt && !monthlyExpired ? statusData?.monthlyCredits ?? statusData?.monthly_credits ?? 0 : 0;

  // Màn hình thanh toán thành công
  if (activated) {
    return (
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
        <View
          style={(Platform.OS === 'web' ? {
            position: 'fixed' as any,
            top: 0, left: 0, right: 0, bottom: 0,
            zIndex: 9999, justifyContent: 'center', alignItems: 'center',
            backgroundColor: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)',
            padding: 16,
          } : {
            flex: 1, backgroundColor: 'rgba(0,0,0,0.7)',
            justifyContent: 'center', alignItems: 'center', padding: 16,
          }) as any}
        >
          <ScrollView style={{ flexGrow: 0, backgroundColor: '#fff', borderRadius: 28, width: '100%', maxWidth: 460 }}
            contentContainerStyle={{ padding: compact ? 20 : 36, alignItems: 'center' }}>
            <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: '#ECFDF5', alignItems: 'center', justifyContent: 'center', marginBottom: 20 }}>
              <Text style={{ fontSize: 44 }}>🎉</Text>
            </View>
            <Text style={{ fontSize: 22, fontWeight: '800', color: '#1B3A2D', marginBottom: 8, textAlign: 'center' }}>
              Thanh Toán Thành Công!
            </Text>
            <Text style={{ color: '#059669', textAlign: 'center', marginBottom: 12, fontWeight: '700', fontSize: 16 }}>
              Gói dịch vụ đã được kích hoạt thành công! ✨
            </Text>
            <Text style={{ color: '#64748B', textAlign: 'center', marginBottom: 24, lineHeight: 20, fontSize: 13 }}>
              Toàn bộ đặc quyền cao cấp đã được mở khóa ngay trên tài khoản của bạn.
            </Text>
            <Pressable
              onPress={() => {
                onClose();
                refetchStatus();
              }}
              style={{ backgroundColor: BRAND_COLORS.primary, borderRadius: 50, paddingHorizontal: 36, paddingVertical: 14, width: '100%', alignItems: 'center' }}
            >
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 15, textAlign: 'center' }}>Bắt đầu trải nghiệm ngay ✨</Text>
            </Pressable>
          </ScrollView>
        </View>
      </Modal>
    );
  }

  // Nội dung chuyển khoản chuẩn: Ưu tiên description do cổng PayOS cấp (chứa mã định danh CS...)
  const transferContent =
    orderData?.description ||
    orderData?.orderId ||
    (orderData?.orderCode ? `VIVU${orderData.orderCode}` : '');

  // Xây dựng QR image URL
  let qrImage = '';
  if (orderData) {
    const directQr = orderData.qrCode || orderData.qrCodeUrl;
    const webUrl = orderData.checkoutUrl || orderData.payUrl;
    const momoDeeplink = orderData.deeplink;

    if (orderData.method === 'momo') {
      if (directQr) {
        const isImageUrl =
          directQr.startsWith('data:image/') ||
          (directQr.startsWith('http') && (directQr.includes('.png') || directQr.includes('.jpg')));
        if (isImageUrl) qrImage = directQr;
        else qrImage = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(directQr)}`;
      } else if (momoDeeplink || webUrl) {
        const target = momoDeeplink || webUrl;
        qrImage = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(target)}`;
      }
    } else {
      // PayOS / VietQR: Ưu tiên mã directQr (chuỗi VietQR chuẩn gốc từ PayOS)
      if (directQr) {
        const isImageUrl =
          directQr.startsWith('data:image/') ||
          (directQr.startsWith('http') && (directQr.includes('vietqr.io') || directQr.includes('.png') || directQr.includes('.jpg')));
        if (isImageUrl) {
          qrImage = directQr;
        } else {
          qrImage = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(directQr)}`;
        }
      } else if (orderData.accountNumber && orderData.amount) {
        // Fallback sang vietqr.io với đúng bin, accountNumber và transferContent chuẩn PayOS
        const bin = orderData.bin || '970422';
        const addInfo = encodeURIComponent(transferContent);
        const accName = encodeURIComponent(orderData.accountName || 'MAI TUAN VINH');
        qrImage = `https://img.vietqr.io/image/${bin}-${orderData.accountNumber}-compact2.png?amount=${orderData.amount}&addInfo=${addInfo}&accountName=${accName}`;
      } else if (webUrl) {
        qrImage = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(webUrl)}`;
      }
    }
  }

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View
        style={(Platform.OS === 'web' ? {
          position: 'fixed' as any,
          top: 0, left: 0, right: 0, bottom: 0,
          zIndex: 9999, justifyContent: 'center', alignItems: 'center',
          backgroundColor: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)',
          padding: 16,
        } : {
          flex: 1, backgroundColor: 'rgba(0,0,0,0.7)',
          justifyContent: 'center', alignItems: 'center', padding: 16,
        }) as any}
      >
        <View
          style={{
            backgroundColor: '#ffffff',
            borderRadius: 24,
            width: '100%',
            maxWidth: 780,
            maxHeight: '92%',
            overflow: 'hidden',
            borderWidth: 1,
            borderColor: '#E2E8F0',
            shadowColor: '#000',
            shadowOffset: { width: 0, height: 16 },
            shadowOpacity: 0.2,
            shadowRadius: 28,
            elevation: 16,
          }}
        >
          {/* Header */}
          <View style={{ backgroundColor: '#1B3A2D', paddingHorizontal: compact ? 14 : 24, paddingVertical: compact ? 10 : 18, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 36, height: 36, flexShrink: 0, borderRadius: 18, backgroundColor: 'rgba(110,231,183,0.2)', alignItems: 'center', justifyContent: 'center' }}>
                <Crown size={22} color="#6EE7B7" />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 18, fontWeight: '800', color: '#ffffff' }}>Gói Dịch Vụ ViVu Pro</Text>
                <Text style={{ fontSize: 12, color: '#A7F3D0' }}>Nâng tầm trải nghiệm du lịch thông minh</Text>
              </View>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityLabel="close-modal"
              accessibilityRole="button"
              style={{ width: 44, height: 44, flexShrink: 0, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' }}
            >
              <X size={18} color="#ffffff" />
            </Pressable>
          </View>

          {/* Navigation Tabs */}
          <View style={{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#E2E8F0', backgroundColor: '#F8FAFC' }}>
            <Pressable
              onPress={() => { setActiveTab('upgrade'); setOrderData(null); }}
              style={{
                flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: 6, paddingVertical: 8, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6,
                borderBottomWidth: 2, borderBottomColor: activeTab === 'upgrade' ? BRAND_COLORS.primary : 'transparent',
              }}
            >
              <Sparkles size={16} color={activeTab === 'upgrade' ? BRAND_COLORS.primary : '#64748B'} />
              <Text style={{ flexShrink: 1, textAlign: 'center', fontSize: 13, fontWeight: '700', color: activeTab === 'upgrade' ? BRAND_COLORS.primary : '#64748B' }}>
                Nâng Cấp Gói
              </Text>
            </Pressable>
            <Pressable
              onPress={() => { setActiveTab('history'); setOrderData(null); }}
              style={{
                flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: 6, paddingVertical: 8, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6,
                borderBottomWidth: 2, borderBottomColor: activeTab === 'history' ? BRAND_COLORS.primary : 'transparent',
              }}
            >
              <History size={16} color={activeTab === 'history' ? BRAND_COLORS.primary : '#64748B'} />
              <Text style={{ flexShrink: 1, textAlign: 'center', fontSize: 13, fontWeight: '700', color: activeTab === 'history' ? BRAND_COLORS.primary : '#64748B' }}>
                Lịch Sử Giao Dịch
              </Text>
            </Pressable>
          </View>

          {/* Body Content */}
          <ScrollView style={{ flexGrow: 0, minHeight: 0 }} contentContainerStyle={{ padding: compact ? 12 : 24, gap: 16 }}>
            {errorMessage ? (
              <View style={{ backgroundColor: '#FEF2F2', padding: 14, borderRadius: 14, borderWidth: 1, borderColor: '#FECACA', flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                <AlertTriangle size={18} color="#DC2626" />
                <Text accessibilityRole="alert" style={{ fontSize: 13, color: '#991B1B', fontWeight: '600', flex: 1 }}>{errorMessage}</Text>
              </View>
            ) : null}

            {/* TAB 1: NÂNG CẤP GÓI */}
            {activeTab === 'upgrade' && (
              <>
                {/* Quyền Pro đang sử dụng */}
                <View
                  style={{
                    backgroundColor: isCurrentPremium ? '#FEFCE8' : '#F8FAFC',
                    borderColor: isCurrentPremium ? '#FDE047' : '#E2E8F0',
                    borderWidth: 1.5,
                    borderRadius: 16,
                    padding: 16,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexGrow: 1, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}>
                      {isCurrentPremium ? <Crown size={20} color="#CA8A04" style={{ flexShrink: 0 }} /> : <Sparkles size={20} color="#64748B" style={{ flexShrink: 0 }} />}
                      <Text style={{ fontSize: 13, fontWeight: '800', color: isCurrentPremium ? '#854D0E' : '#334155', flexShrink: 1 }}>
                        Tài khoản: {statusData?.planName || (annualUntil ? 'Pro Gia Đình' : isCurrentPremium ? 'Gói Pro' : 'Chưa có gói Pro')}
                      </Text>
                    </View>
                    <View style={{ backgroundColor: isCurrentPremium ? '#CA8A04' : '#64748B', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3, flexShrink: 0 }}>
                      <Text style={{ color: '#fff', fontSize: 10, fontWeight: '800' }}>
                        {isCurrentPremium ? 'ĐANG HOẠT ĐỘNG' : 'CHƯA CÓ PRO'}
                      </Text>
                    </View>
                  </View>

                  {annualUntil ? (
                    <View testID="wallet-pro-family" style={{ backgroundColor: '#ECFDF5', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#A7F3D0', gap: 5 }}>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#065F46' }}>Lập chuyến Pro không giới hạn</Text>
                      <Text style={{ fontSize: 12, color: '#047857' }}>Có hiệu lực đến {new Date(annualUntil).toLocaleDateString('vi-VN')}</Text>
                    </View>
                  ) : (
                    <>
                      {/* Pro không thời hạn */}
                      <View testID="wallet-pro-permanent" style={{ backgroundColor: '#ECFDF5', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#A7F3D0', gap: 5 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, marginRight: 8 }}>
                            <Crown size={16} color="#047857" style={{ flexShrink: 0 }} />
                            <Text numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 13, fontWeight: '800', color: '#065F46', flexShrink: 1 }}>
                              Pro không thời hạn
                            </Text>
                          </View>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: '#047857', flexShrink: 0 }}>
                            {wallet.singleCredits} lượt
                          </Text>
                        </View>
                        <Text style={{ fontSize: 11, color: '#047857', paddingLeft: 22 }}>Không có ngày hết hạn • dùng cho AI Pro và Live Map</Text>
                      </View>
                      {/* Pro có hạn */}
                      <View testID="wallet-pro-timed" style={{ backgroundColor: '#FFFBEB', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#FDE68A', gap: 5 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexGrow: 1, flexShrink: 1 }}>
                            <Calendar size={16} color="#B45309" style={{ flexShrink: 0 }} />
                            <Text numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 13, fontWeight: '800', color: '#92400E', flexShrink: 1 }}>
                              Pro có hạn
                            </Text>
                          </View>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: '#92400E', flexShrink: 0 }}>
                            {monthlyAvailable} lượt khả dụng
                          </Text>
                        </View>
                        <Text style={{ fontSize: 11, color: '#92400E', paddingLeft: 22 }}>{monthlyExpiresAt ? `${monthlyExpired ? 'Đã hết hạn' : monthlyAvailable > 0 ? 'Còn hạn' : 'Đã dùng hết lượt, thời hạn còn hiệu lực'} • đến ${new Date(monthlyExpiresAt).toLocaleDateString('vi-VN')}` : 'Chưa có gói có hạn • chưa có ngày hết hạn'}</Text>
                        {monthlyExpired && (statusData?.rawMonthlyCredits || 0) > 0 && <Text style={{ fontSize: 11, color: '#92400E', paddingLeft: 22 }}>{statusData?.rawMonthlyCredits} lượt đã hết hạn, không thể sử dụng.</Text>}
                      </View>
                    </>
                  )}
                </View>

                {/* Khi Đang Hiển Thị Mã QR Thanh Toán */}
                {orderData ? (
                  <View style={{ backgroundColor: '#F8FAFC', borderRadius: 20, padding: compact ? 12 : 20, borderWidth: 1.5, borderColor: orderData.method === 'momo' ? '#E879F9' : '#CBD5E1', alignItems: 'center', gap: 14 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                      <View style={{ gap: 2 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#EAB308' }} />
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#854D0E' }}>Đang chờ thanh toán</Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Clock size={14} color="#DC2626" />
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#DC2626' }}>
                            Hết hạn sau: {formatTime(timeLeft)}
                          </Text>
                        </View>
                      </View>
                      <Pressable disabled={checkingOrder} onPress={() => void handleCancelOrder(orderData.orderId || orderData.orderCode)} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#E2E8F0' }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#475569' }}>Hủy / Đổi gói</Text>
                      </Pressable>
                    </View>

                    {/* QR Code Container */}
                    {qrImage ? (
                      <View style={{
                        width: '100%', maxWidth: 248, padding: 12, backgroundColor: '#fff', borderRadius: 16, borderWidth: 2,
                        borderColor: orderData.method === 'momo' ? '#A21CAF' : '#10B981',
                        alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 10,
                      }}>
                        <Image
                          source={{ uri: qrImage }}
                          style={{ width: '100%', aspectRatio: 1, borderRadius: 8 }}
                          resizeMode="contain"
                        />
                        <Text style={{ marginTop: 10, fontSize: 16, fontWeight: '800', color: orderData.method === 'momo' ? '#86198F' : '#065F46' }}>
                          {formatVND(orderData.amount || selectedPlanObj?.amount || 0)}
                        </Text>
                        <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2, textAlign: 'center' }}>
                          {orderData.method === 'momo' ? 'Mở MoMo quét QR hoặc bấm nút bên dưới' : 'Quét mã VietQR bằng mọi ứng dụng ngân hàng'}
                        </Text>
                      </View>
                    ) : (
                      <ActivityIndicator size="large" color={BRAND_COLORS.primary} />
                    )}

                    {/* Nút mở trực tiếp cổng thanh toán MoMo / PayOS */}
                    {(orderData.payUrl || orderData.deeplink || orderData.checkoutUrl) && (
                      <View style={{ width: '100%', gap: 6 }}>
                        <Pressable
                          onPress={() => {
                            const targetUrl = orderData.payUrl || orderData.deeplink || orderData.checkoutUrl;
                            if (Platform.OS === 'web' && typeof window !== 'undefined') {
                              window.open(targetUrl, '_blank');
                            } else {
                              Linking.openURL(targetUrl).catch(() => {});
                            }
                          }}
                          style={{
                            backgroundColor: orderData.method === 'momo' ? '#A21CAF' : BRAND_COLORS.primary,
                            paddingVertical: 14,
                            paddingHorizontal: 20,
                            borderRadius: 14,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 8,
                            width: '100%',
                            shadowColor: orderData.method === 'momo' ? '#A21CAF' : BRAND_COLORS.primary,
                            shadowOpacity: 0.25,
                            shadowRadius: 10,
                          }}
                        >
                          <ExternalLink size={16} color="#fff" />
                          <Text style={{ color: '#fff', fontWeight: '800', fontSize: 14, flexShrink: 1, textAlign: 'center' }}>
                            {orderData.method === 'momo' ? 'Mở Cổng / Ứng Dụng MoMo Để Thanh Toán' : 'Mở Trang Thanh Toán PayOS Trực Tiếp'}
                          </Text>
                        </Pressable>
                        {orderData.method === 'momo' && (
                          <Text style={{ fontSize: 11, color: '#64748B', textAlign: 'center' }}>
                            Khuyên dùng: Bấm nút trên để mở MoMo xác nhận thanh toán tức thì
                          </Text>
                        )}
                      </View>
                    )}

                    {/* Chi tiết thông tin chuyển khoản */}
                    <View style={{ width: '100%', backgroundColor: '#fff', borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: '#E2E8F0' }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontSize: 12, color: '#64748B' }}>Mã đơn hàng:</Text>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F172A' }}>{orderData.orderId || orderData.orderCode}</Text>
                      </View>

                      {orderData.method === 'payos' && (
                        <>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text style={{ fontSize: 12, color: '#64748B' }}>Ngân hàng:</Text>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F172A' }}>MBBank (Quân Đội)</Text>
                          </View>

                          {orderData.accountNumber && (
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                              <Text style={{ fontSize: 12, color: '#64748B' }}>Số tài khoản:</Text>
                              <Pressable
                                onPress={() => handleCopy(orderData.accountNumber, 'acc')}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#F1F5F9', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}
                              >
                                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A' }}>{orderData.accountNumber}</Text>
                                {copiedField === 'acc' ? <CheckCircle2 size={13} color="#10B981" /> : <Copy size={13} color="#64748B" />}
                              </Pressable>
                            </View>
                          )}

                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text style={{ fontSize: 12, color: '#64748B' }}>Chủ tài khoản:</Text>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F172A' }}>{orderData.accountName || 'MAI TUAN VINH'}</Text>
                          </View>

                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text style={{ fontSize: 12, color: '#64748B' }}>Số tiền:</Text>
                            <Pressable
                              onPress={() => handleCopy(String(orderData.amount), 'amount')}
                              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#ECFDF5', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '800', color: '#047857' }}>{formatVND(orderData.amount)}</Text>
                              {copiedField === 'amount' ? <CheckCircle2 size={13} color="#10B981" /> : <Copy size={13} color="#047857" />}
                            </Pressable>
                          </View>

                          <View style={{ backgroundColor: '#FEF3C7', padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#FDE68A', gap: 4 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', alignItems: 'center' }}>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#92400E' }}>Nội dung chuyển khoản (bắt buộc):</Text>
                              <Pressable
                                onPress={() => handleCopy(transferContent, 'content')}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FDE68A', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '800', color: '#78350F' }}>Sao chép</Text>
                                {copiedField === 'content' ? <CheckCircle2 size={13} color="#047857" /> : <Copy size={13} color="#78350F" />}
                              </Pressable>
                            </View>
                            <Text style={{ fontSize: 13, fontWeight: '900', color: '#B45309', letterSpacing: 0.5 }}>{transferContent}</Text>
                            <Text style={{ fontSize: 10, color: '#A16207' }}>* Giữ nguyên nội dung này để hệ thống kích hoạt tự động</Text>
                          </View>
                        </>
                      )}

                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontSize: 12, color: '#64748B' }}>Phương thức:</Text>
                        <Text style={{ fontSize: 12, fontWeight: '700', flexShrink: 1, textAlign: 'right', color: orderData.method === 'momo' ? '#A21CAF' : '#0F172A' }}>
                          {orderData.method === 'momo' ? 'Ví Điện Tử MoMo 💜' : 'VietQR (Chuyển khoản 24/7)'}
                        </Text>
                      </View>
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <ActivityIndicator size="small" color={orderData.method === 'momo' ? '#A21CAF' : '#10B981'} />
                      <Text style={{ fontSize: 12, color: orderData.method === 'momo' ? '#86198F' : '#047857', fontWeight: '600', flexShrink: 1 }}>
                        Hệ thống đang tự động lắng nghe giao dịch...
                      </Text>
                    </View>
                  </View>
                ) : (
                  <>
                    {/* Danh sách các gói (Render động từ API plans) */}
                    <View style={{ gap: 12 }}>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#1B3A2D', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                        1. Chọn Gói Dịch Vụ
                      </Text>

                      {plansLoading ? (
                        <View style={{ paddingVertical: 36, alignItems: 'center', gap: 8 }}>
                          <ActivityIndicator size="small" color={BRAND_COLORS.primary} />
                          <Text style={{ fontSize: 12, color: '#64748B' }}>Đang nạp bảng giá gói cước...</Text>
                        </View>
                      ) : plans.length === 0 ? (
                        <View style={{ paddingVertical: 24, alignItems: 'center' }}>
                          <Text style={{ fontSize: 13, color: '#64748B' }}>Hiện chưa có gói cước nào được kích hoạt.</Text>
                        </View>
                      ) : (
                        <View
                          style={{
                            flexDirection: 'row',
                            flexWrap: 'wrap',
                            gap: 12,
                          }}
                        >
                          {plans.map((plan) => {
                            const isSelected = selectedPlan === plan.id;
                            const isDuration = (plan.duration_days ?? 0) > 0;
                            const badge = plan.is_unlimited ? '👑 GIA ĐÌNH' : isDuration ? '👑 THEO THỜI HẠN' : '⚡ THEO LƯỢT';
                            const durationLabel = isDuration
                              ? `Có hạn ${plan.duration_days} ngày`
                              : 'Không giới hạn thời gian';
                            const quotaBenefit = plan.is_unlimited ? 'Lập chuyến Pro không giới hạn' : isDuration
                              ? `+${plan.quota_total_grant} lượt Pro trong ${plan.duration_days} ngày`
                              : `+${plan.quota_total_grant} lượt tạo/nâng cấp chuyến đi Pro vĩnh viễn`;
                            const desc = getPlanDescription(plan);
                            const features = plan.features && plan.features.length > 0
                              ? plan.features
                              : [
                                  quotaBenefit,
                                  'Đầy đủ tính năng AI Pro Live Map & Xếp lịch thông minh',
                                  durationLabel,
                                ];

                            return (
                              <Pressable
                                key={plan.id}
                                onPress={() => setSelectedPlan(plan.id)}
                                style={{
                                  flexGrow: 1,
                                  flexShrink: 1,
                                  flexBasis: 210,
                                  minWidth: 0,
                                  borderRadius: 18,
                                  padding: 16,
                                  borderWidth: 2,
                                  borderColor: isSelected ? BRAND_COLORS.primary : '#CBD5E1',
                                  backgroundColor: isSelected ? '#F0FDF4' : '#ffffff',
                                  gap: 8,
                                  shadowColor: isSelected ? '#10B981' : 'transparent',
                                  shadowOpacity: 0.1,
                                  shadowRadius: 10,
                                }}
                              >
                                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <Text style={{ fontSize: 24 }}>{plan.icon || (isDuration ? '👑' : '⚡')}</Text>
                                  <View style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 3,
                                    borderRadius: 10,
                                    backgroundColor: isSelected ? '#10B981' : (isDuration ? '#FEF3C7' : '#E0F2FE'),
                                  }}>
                                    <Text style={{
                                      fontSize: 10,
                                      fontWeight: '800',
                                      color: isSelected ? '#fff' : (isDuration ? '#B45309' : '#0369A1'),
                                    }}>
                                      {badge}
                                    </Text>
                                  </View>
                                </View>

                                <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F172A' }}>{plan.label}</Text>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 7 }}>
                                  {getPlanOriginalPrice(plan) && (
                                    <Text style={{ color: '#64748B', textDecorationLine: 'line-through' }}>{formatVND(getPlanOriginalPrice(plan)!)}</Text>
                                  )}
                                  <Text style={{ fontSize: 18, fontWeight: '900', color: BRAND_COLORS.primary }}>{formatVND(plan.amount)}</Text>
                                </View>

                                <View style={{
                                  backgroundColor: isSelected ? '#DCFCE7' : '#F1F5F9',
                                  paddingHorizontal: 8,
                                  paddingVertical: 4,
                                  borderRadius: 8,
                                  alignSelf: 'flex-start',
                                }}>
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: isSelected ? '#166534' : '#475569' }}>
                                    ⏳ {durationLabel}
                                  </Text>
                                </View>

                                <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '600' }}>{desc}</Text>

                                <View style={{ borderTopWidth: 1, borderTopColor: '#E2E8F0', paddingTop: 8, gap: 4 }}>
                                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                    <Check size={12} color="#10B981" />
                                    <Text style={{ fontSize: 11, color: '#166534', fontWeight: '700', flexShrink: 1 }}>
                                      {quotaBenefit}
                                    </Text>
                                  </View>
                                  {features.slice(1, 3).map((f, i) => (
                                    <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                      <Check size={12} color="#10B981" />
                                      <Text style={{ fontSize: 11, color: '#475569', flexShrink: 1 }}>{f}</Text>
                                    </View>
                                  ))}
                                </View>
                              </Pressable>
                            );
                          })}
                        </View>
                      )}

                      {statusData?.familyRole === 'member' && (
                        <Text className="text-sm text-brand-textSoft">Bạn đang dùng quyền Gia Đình của trưởng nhóm. Bạn có thể mua khi đã rời nhóm.</Text>
                      )}
                      {needsReplacement && (
                        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: replacePersonal }}
                          onPress={() => setReplacePersonal(value => !value)}
                          className="flex-row gap-2 p-3 rounded-xl border border-brand-line">
                          <Text className="font-bold text-brand-primary">{replacePersonal ? '☑' : '☐'}</Text>
                          <Text className="flex-1 text-sm text-brand-text">Tôi đồng ý thay thế gói Pro cá nhân và phần lượt còn lại khi gói Gia Đình được kích hoạt.</Text>
                        </Pressable>
                      )}

                      {/* Chú thích gia hạn chỉ hiện đúng với gói đang chọn */}
                      {selectedPlanObj && (
                        <View style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: '#F1F5F9' }}>
                          <Text style={{ fontSize: 11, color: '#475569', fontStyle: 'italic' }}>
                            💡 {selectedPlanObj.is_unlimited ? (statusData?.annualUntil ? `Gia hạn thêm ${selectedPlanObj.duration_days} ngày. ${describeFamilyMemberLimit(selectedPlanObj.family_member_limit)}.` : `Lập chuyến Pro không giới hạn. ${describeFamilyMemberLimit(selectedPlanObj.family_member_limit)}.`) : selectedPlanObj.duration_days > 0
                              ? `Mua khi còn hạn sẽ cộng dồn lượt và cộng thêm ${selectedPlanObj.duration_days} ngày.`
                              : `Cộng dồn ${selectedPlanObj.quota_total_grant} lượt, không thời hạn.`}
                          </Text>
                        </View>
                      )}
                    </View>

                    {/* Phương thức thanh toán */}
                    <View style={{ gap: 10 }}>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#1B3A2D', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                        2. Chọn Phương Thức Thanh Toán
                      </Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                        {/* PayOS VietQR */}
                        <Pressable
                          onPress={() => setPaymentMethod('payos')}
                          style={{
                            flexGrow: 1, flexShrink: 1, flexBasis: 205, minWidth: 0, padding: 14, borderRadius: 16, borderWidth: 1.5,
                            borderColor: paymentMethod === 'payos' ? BRAND_COLORS.primary : '#CBD5E1',
                            backgroundColor: paymentMethod === 'payos' ? '#F0FDF4' : '#fff',
                            flexDirection: 'row', alignItems: 'center', gap: 10,
                          }}
                        >
                          <CreditCard size={22} color={paymentMethod === 'payos' ? BRAND_COLORS.primary : '#64748B'} />
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A' }}>VietQR (Ngân hàng)</Text>
                            <Text style={{ fontSize: 11, color: '#64748B' }}>Quét mã chuyển khoản tức thì</Text>
                          </View>
                        </Pressable>

                        {/* MoMo */}
                        <Pressable
                          onPress={() => setPaymentMethod('momo')}
                          style={{
                            flexGrow: 1, flexShrink: 1, flexBasis: 205, minWidth: 0, padding: 14, borderRadius: 16, borderWidth: 1.5,
                            borderColor: paymentMethod === 'momo' ? '#A21CAF' : '#CBD5E1',
                            backgroundColor: paymentMethod === 'momo' ? '#FDF4FF' : '#fff',
                            flexDirection: 'row', alignItems: 'center', gap: 10,
                          }}
                        >
                          <Text style={{ fontSize: 20 }}>💜</Text>
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A' }}>Ví MoMo</Text>
                            <Text style={{ fontSize: 11, color: '#64748B' }}>Cổng thanh toán điện tử MoMo</Text>
                          </View>
                        </Pressable>
                      </View>
                    </View>

                    {/* Nút thanh toán động theo gói đang chọn */}
                    <Pressable
                      onPress={handleCreateOrder}
                      disabled={loading || !selectedPlanObj || (needsReplacement && !replacePersonal)}
                      style={{
                        backgroundColor: BRAND_COLORS.primary,
                        paddingVertical: 14, paddingHorizontal: 12, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
                        flexDirection: 'row', gap: 8, shadowColor: BRAND_COLORS.primary, shadowOpacity: 0.25, shadowRadius: 12,
                        opacity: loading || !selectedPlanObj || (needsReplacement && !replacePersonal) ? 0.7 : 1,
                      }}
                    >
                      {loading ? (
                        <ActivityIndicator size="small" color="#fff" />
                      ) : (
                        <>
                          <ShieldCheck size={18} color="#fff" />
                          <Text style={{ color: '#fff', fontWeight: '800', fontSize: 15, flexShrink: 1, textAlign: 'center' }}>
                            {selectedPlanObj
                              ? `Thanh toán ${selectedPlanObj.label} — ${formatVND(selectedPlanObj.amount)}`
                              : 'Chọn gói cước để tiếp tục'}
                          </Text>
                        </>
                      )}
                    </Pressable>
                  </>
                )}
              </>
            )}

            {/* TAB 2: LỊCH SỬ GIAO DỊCH */}
            {activeTab === 'history' && (
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: '#1B3A2D', flexShrink: 1 }}>
                    Lịch Sử Đơn Hàng Của Bạn
                  </Text>
                  <Pressable onPress={() => refetchHistory()} style={{ padding: 6, borderRadius: 8, backgroundColor: '#F1F5F9' }}>
                    <RefreshCw size={14} color="#475569" />
                  </Pressable>
                </View>

                {historyLoading ? (
                  <View style={{ paddingVertical: 40, alignItems: 'center' }}>
                    <ActivityIndicator size="small" color={BRAND_COLORS.primary} />
                  </View>
                ) : !historyData?.orders || historyData.orders.length === 0 ? (
                  <View style={{ paddingVertical: 40, alignItems: 'center', gap: 10 }}>
                    <Text style={{ fontSize: 32 }}>📜</Text>
                    <Text style={{ fontSize: 14, color: '#64748B', fontWeight: '600' }}>Bạn chưa có giao dịch nào.</Text>
                  </View>
                ) : (
                  <View style={{ gap: 10 }}>
                    {historyData.orders.map((order) => {
                      const isCompleted = order.status === 'completed' || order.status === 'success';
                      const isPending = order.status === 'pending';
                      const matchingPlan = plans.find((p) => p.id === order.plan);
                      const orderPlanLabel = matchingPlan?.label || order.plan || 'Gói Pro';
                      const orderCodeLabel = order.order_code ? `#${order.order_code}` : `#${order.id.slice(0, 8)}`;
                      const methodLabel = order.method === 'momo' ? 'MoMo' : (order.method === 'payos' ? 'VietQR' : String(order.method || 'VietQR').toUpperCase());
                      const statusLabel = isCompleted ? 'THÀNH CÔNG' : (isPending ? 'CHỜ THANH TOÁN' : 'ĐÃ HỦY');
                      const statusBg = isCompleted ? '#DCFCE7' : (isPending ? '#FEF9C3' : '#FEE2E2');
                      const statusColor = isCompleted ? '#166534' : (isPending ? '#854D0E' : '#991B1B');
                      const createdDateStr = order.created_at
                        ? new Date(order.created_at).toLocaleString('vi-VN')
                        : 'Vừa xong';

                      return (
                        <View
                          key={order.id}
                          style={{
                            padding: 14, borderRadius: 14, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC',
                            flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                          }}
                        >
                          <View style={{ gap: 4, flex: 1, minWidth: 0, marginRight: 12 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                              <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F172A' }}>
                                Mã: {orderCodeLabel}
                              </Text>
                              <View style={{
                                paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10,
                                backgroundColor: statusBg,
                              }}>
                                <Text style={{
                                  fontSize: 10, fontWeight: '800',
                                  color: statusColor,
                                }}>
                                  {statusLabel}
                                </Text>
                              </View>
                            </View>
                            <Text style={{ fontSize: 12, color: '#334155', fontWeight: '600' }}>
                              Gói: <Text style={{ fontWeight: '700', color: '#0F172A' }}>{orderPlanLabel}</Text>
                            </Text>
                            <Text style={{ fontSize: 11, color: '#64748B' }}>
                              Phương thức: {methodLabel} • {createdDateStr}
                            </Text>
                            {isPending && (
                              <Pressable accessibilityRole="button" disabled={checkingOrder}
                                onPress={() => void handleCancelOrder(order.id)}>
                                <Text style={{ fontSize: 12, fontWeight: '700', color: '#991B1B' }}>Hủy đơn chờ thanh toán</Text>
                              </Pressable>
                            )}
                          </View>
                          <Text style={{ fontSize: 15, fontWeight: '900', color: isCompleted ? '#059669' : '#0F172A' }}>
                            {formatVND(order.amount)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            )}

          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
