import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, Image, RefreshControl, Platform, TextInput, Modal, Linking, useWindowDimensions } from 'react-native';
import notify from '../../lib/notify';
import { useRouter } from 'expo-router';
import { useAuth } from '../../hooks/useAuth';
import { usePaymentStatus } from '../../hooks/usePaymentStatus';
import { api } from '../../lib/api';
import { DEFAULT_WEB_COLOR, readWebColor, readWebDisplaySize, saveWebColor, saveWebDisplaySize, WEB_DISPLAY_SIZES, WEB_THEME, WebDisplaySize } from '../../lib/webAppearance';
import { User, MapPin, Calendar, Heart, ArrowLeft, LogOut, Sparkles, ChevronRight, ChevronLeft, Star, Trash2, Plus, Tag, X, ExternalLink, ThumbsUp, MessageSquare, Camera, Edit3, KeyRound, Lock } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import PageSkeleton from '../../components/loading/PageSkeleton';
import { PREFERENCE_OPTIONS, APP_ROUTES, POST_CATEGORIES } from '../../constants';
import CreatePostModal from '../../components/CreatePostModal';
import ConfirmModal from '../../components/ConfirmModal';
import EditProfileModal from '../../components/EditProfileModal';
import ChangePasswordModal from '../../components/ChangePasswordModal';
import ReactionsListModal from '../../components/ReactionsListModal';
import NotificationBell from '../../components/NotificationBell';

interface TripItem {
  id: string;
  title: string;
  destination_city: string;
  start_date: string;
  end_date: string;
  budget_total: number;
  status: string;
  preferences?: any;
}

const formatRelativeTime = (dateString: string) => {
  if (!dateString) return '';
  const date = new Date(dateString);
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);
  
  if (diffInSeconds < 60) return 'Vừa xong';
  if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)} phút trước`;
  if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)} giờ trước`;
  if (diffInSeconds < 172800) return 'Hôm qua';
  return date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

export default function ProfileScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const compactProfile = useWindowDimensions().width < 420;
  const { session, user, profile, signOut, refreshProfile, isGoogleLinked, linkGoogleAccount } = useAuth();
  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const { paymentStatus, isPending: isPaymentPending, isError: isPaymentError } = usePaymentStatus();
  const [webDisplaySize, setWebDisplaySize] = useState<WebDisplaySize>(100);
  const [webColor, setWebColor] = useState(DEFAULT_WEB_COLOR);
  const startGoogleLink = async () => {
    setLinkingGoogle(true);
    try {
      await linkGoogleAccount();
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Không liên kết được Google. Vui lòng thử lại.');
    } finally {
      setLinkingGoogle(false);
    }
  };
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    setWebDisplaySize(readWebDisplaySize(user?.id));
    setWebColor(readWebColor(user?.id));
  }, [user?.id]);

  const membershipLabel = paymentStatus?.annualUntil ? '👑 Thành viên Pro Gia Đình'
    : (paymentStatus?.isPremium || (!paymentStatus && profile?.is_premium)) ? '⭐ Thành viên Premium'
    : isPaymentPending ? 'Đang kiểm tra gói'
    : isPaymentError ? 'Chưa xác định gói'
    : '🌱 Thành viên Miễn phí';
  const [trips, setTrips] = useState<TripItem[]>([]);
  const [loadingTrips, setLoadingTrips] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Tab & Posts State
  const [activeTab, setActiveTab] = useState<'trips' | 'posts'>('trips');
  const [myPosts, setMyPosts] = useState<any[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [showCreatePostModal, setShowCreatePostModal] = useState(false);
  const [previewGallery, setPreviewGallery] = useState<{ images: string[]; activeIndex: number } | null>(null);
  const [postToDelete, setPostToDelete] = useState<{ id: string; place_name: string } | null>(null);
  const [showReactionsModalFor, setShowReactionsModalFor] = useState<{ id: string, total: number } | null>(null);

  const [userPrefs, setUserPrefs] = useState<string[]>([]);
  const [customPrefInput, setCustomPrefInput] = useState('');
  const [savingPrefs, setSavingPrefs] = useState(false);

  // Edit Profile & Change Password Modals State
  const [showEditProfileModal, setShowEditProfileModal] = useState(false);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);

  useEffect(() => {
    if (profile?.preferences && Array.isArray(profile.preferences)) {
      setUserPrefs(profile.preferences);
    } else {
      setUserPrefs([
        '🌿 Thiên nhiên & Sinh thái',
        '☕ Cà phê view đẹp',
        '🍜 Ẩm thực & Đặc sản',
        '📸 Check-in sống ảo',
      ]);
    }
  }, [profile?.preferences]);

  const togglePreference = (prefLabel: string) => {
    setUserPrefs((prev) =>
      prev.includes(prefLabel)
        ? prev.filter((p) => p !== prefLabel)
        : [...prev, prefLabel]
    );
  };

  const handleAddCustomPreference = () => {
    if (!customPrefInput.trim()) return;
    const cleanTag = customPrefInput.trim();
    if (!userPrefs.includes(cleanTag)) {
      setUserPrefs((prev) => [...prev, cleanTag]);
    }
    setCustomPrefInput('');
  };

  const handleSavePreferences = async () => {
    if (!user?.id) return;
    setSavingPrefs(true);
    try {
      await api.put('/auth/profile', { preferences: userPrefs });
      await refreshProfile();
    } catch (err) {
      console.error('Lỗi khi lưu sở thích:', err);
    } finally {
      setSavingPrefs(false);
    }
  };

  const isWeb = Platform.OS === 'web';

  const loadProfileData = async () => {
    if (!user?.id) return;
    try {
      setLoadingTrips(true);
      // Dùng API thay vì truy vấn Supabase trực tiếp để lấy cả chuyến đi cộng tác
      const res = await api.get('/trips');
      if (res.data) {
        setTrips(res.data);
      }
    } catch (err) {
      console.error('Lỗi lấy danh sách chuyến đi:', err);
    } finally {
      setLoadingTrips(false);
    }
  };

  const loadMyPosts = async () => {
    if (!user?.id) return;
    try {
      setLoadingPosts(true);
      const res = await api.get('/posts/my-posts');
      if (res.data?.posts) {
        const sorted = res.data.posts.sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        setMyPosts(sorted);
      }
    } catch (err) {
      console.error('Lỗi lấy bài viết của tôi:', err);
    } finally {
      setLoadingPosts(false);
    }
  };

  useEffect(() => {
    loadProfileData();
    loadMyPosts();
  }, [user?.id]);

  const onRefresh = async () => {
    setRefreshing(true);
    await refreshProfile();
    await Promise.all([loadProfileData(), loadMyPosts()]);
    setRefreshing(false);
  };

  const preferencesList: string[] = (profile as any)?.preferences || [
    '🌿 Du lịch chữa lành',
    '☕ Cà phê view đẹp',
    '🍜 Khám phá ẩm thực',
    '📸 Check-in sống ảo',
  ];

  return (
    <View style={{ flex: 1, backgroundColor: WEB_THEME.background }}>
      {/* Header Bar */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 20,
          paddingTop: Math.max(isWeb ? 20 : 48, insets.top + 10),
          paddingBottom: 16,
          backgroundColor: WEB_THEME.card,
          borderBottomWidth: 1,
          borderBottomColor: 'rgba(27,36,32,0.08)',
        }}
      >
        <Pressable
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace((APP_ROUTES.TRIPS || '/chuyen-di') as any);
            }
          }}
          style={({ pressed }) => [{
            minWidth: 80,
            opacity: pressed ? 0.7 : 1,
          }]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingHorizontal: 6 }}>
            <ArrowLeft size={18} color="#1B2420" />
            <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 14, color: '#1B2420' }}>
              Quay lại
            </Text>
          </View>
        </Pressable>

        <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 17, color: '#1B2420', textAlign: 'center' }}>
          Hồ Sơ Cá Nhân
        </Text>

        <View style={{ minWidth: 80, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'flex-end' }}>
          <NotificationBell />
          <Pressable
            testID="btn-header-signout"
            onPress={signOut}
            style={({ pressed }) => [{
              padding: 6,
              borderRadius: 20,
              backgroundColor: '#FEF2F2',
              opacity: pressed ? 0.7 : 1,
            }]}
          >
            <LogOut size={18} color="#B23B3B" />
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{ paddingHorizontal: compactProfile ? 12 : 20, paddingTop: compactProfile ? 16 : 24,
          paddingBottom: Math.max(100, insets.bottom + 80), maxWidth: 800, alignSelf: 'center', width: '100%' }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[WEB_THEME.primary]} />}
      >
        {/* Profile Card */}
        <View
          style={{
            backgroundColor: WEB_THEME.card,
            borderRadius: 20,
            padding: compactProfile ? 16 : 24,
            alignItems: 'center',
            borderWidth: 1,
            borderColor: 'rgba(27,36,32,0.08)',
            shadowColor: '#000',
            shadowOffset: { width: 0, height: 4 },
            shadowOpacity: 0.04,
            shadowRadius: 12,
            marginBottom: 24,
          }}
        >
          {/* Avatar Container with Edit Badge */}
          <View style={{ position: 'relative', marginBottom: 14 }}>
            {profile?.avatar_url ? (
              <Image
                source={{ uri: profile.avatar_url }}
                style={{ width: 88, height: 88, borderRadius: 44, borderWidth: 3, borderColor: WEB_THEME.primary }}
              />
            ) : (
              <View
                style={{
                  width: 88,
                  height: 88,
                  borderRadius: 44,
                  backgroundColor: 'rgba(15, 76, 92,0.1)',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: 2,
                  borderColor: WEB_THEME.primary,
                }}
              >
                <User size={40} color={WEB_THEME.primary} />
              </View>
            )}

            <Pressable
              testID="btn-open-avatar-edit"
              onPress={() => setShowEditProfileModal(true)}
              style={({ pressed }) => [{
                position: 'absolute',
                bottom: 0,
                right: 0,
                width: 28,
                height: 28,
                borderRadius: 14,
                backgroundColor: WEB_THEME.primary,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 2,
                borderColor: '#FFFFFF',
                opacity: pressed ? 0.8 : 1,
                cursor: 'pointer' as any,
              }]}
            >
              <Camera size={13} color="#FFFFFF" />
            </Pressable>
          </View>

          <Text style={{ fontFamily: 'Lora_700Bold', fontSize: 22, color: '#1B2420', marginBottom: 4, textAlign: 'center' }}>
            {profile?.full_name || 'Người dùng ViVu'}
          </Text>
          <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 13, color: '#6E7B70', marginBottom: 12, textAlign: 'center' }}>
            {user?.email || 'Chưa cập nhật email'}
          </Text>

          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' }}>
            <View style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 100, backgroundColor: 'rgba(15, 76, 92,0.1)' }}>
              <Text style={{ fontFamily: 'BeVietnamPro_600SemiBold', fontSize: 12, color: WEB_THEME.primary }}>
                {membershipLabel}
              </Text>
            </View>
          </View>

          {/* Profile Action Buttons */}
          <View
            style={{
              flexDirection: compactProfile ? 'column' : 'row',
              gap: 12,
              marginTop: 18,
              width: '100%',
              maxWidth: 420,
              justifyContent: 'center',
              alignItems: compactProfile ? 'stretch' : 'center',
            }}
          >
            {/* Nút Chỉnh sửa hồ sơ */}
            <Pressable
              testID="btn-open-edit-profile"
              onPress={() => setShowEditProfileModal(true)}
              style={({ pressed }) => [{
                flex: compactProfile ? undefined : 1,
                opacity: pressed ? 0.85 : 1,
                cursor: 'pointer' as any,
              }]}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  backgroundColor: WEB_THEME.primary,
                  minHeight: 44,
                  paddingVertical: 10,
                  paddingHorizontal: 14,
                  borderRadius: 12,
                }}
              >
                <Edit3 size={15} color="#FFFFFF" />
                <Text numberOfLines={1} style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 13, color: '#FFFFFF' }}>
                  Chỉnh sửa hồ sơ
                </Text>
              </View>
            </Pressable>

            {/* Nút Đổi mật khẩu */}
            <Pressable
              testID="btn-open-change-password"
              onPress={() => setShowChangePasswordModal(true)}
              style={({ pressed }) => [{
                flex: compactProfile ? undefined : 1,
                opacity: pressed ? 0.85 : 1,
                cursor: 'pointer' as any,
              }]}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  backgroundColor: WEB_THEME.card,
                  borderWidth: 1.5,
                  borderColor: '#CBD5E1',
                  minHeight: 44,
                  paddingVertical: 10,
                  paddingHorizontal: 14,
                  borderRadius: 12,
                }}
              >
                <KeyRound size={15} color="#1B2420" />
                <Text numberOfLines={1} style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 13, color: '#1B2420' }}>
                  Đổi mật khẩu
                </Text>
              </View>
            </Pressable>
          </View>
        </View>

        <View className="mb-6 gap-3 rounded-2xl border border-brand-line p-5" style={{ backgroundColor: WEB_THEME.card }}>
          <Text className="font-display text-base font-bold text-brand-primary">Liên kết tài khoản Google</Text>
          {isGoogleLinked ? (
            <Text className="text-sm text-brand-textSoft">
              {profile?.pro_trial_granted ? 'Đã liên kết Google và đã nhận lượt Pro dùng thử.' : 'Tài khoản đã liên kết Google.'}
            </Text>
          ) : (
            <>
              <Text className="text-sm text-brand-textSoft">
                {profile?.pro_trial_granted
                  ? 'Dùng tài khoản Google có cùng email để đăng nhập nhanh.'
                  : 'Liên kết Google có cùng email đăng ký để nhận 1 lượt ViVu Pro dùng thử.'}
              </Text>
              <Pressable accessibilityRole="button" onPress={startGoogleLink} disabled={linkingGoogle}
                className="min-h-11 self-start justify-center rounded-xl bg-brand-primary px-4">
                <Text className="text-sm font-semibold text-white">
                  {linkingGoogle ? 'Đang liên kết…' : 'Liên kết với Google'}
                </Text>
              </Pressable>
            </>
          )}
        </View>

        {Platform.OS === 'web' && user?.id && (
          <View className="mb-6 gap-4 rounded-2xl border border-brand-line p-5" style={{ backgroundColor: WEB_THEME.card }}>
            <Text className="font-display text-base font-bold text-brand-primary">Giao diện web</Text>
            <View className="flex-row flex-wrap items-center justify-between gap-3">
              <Text className="text-sm font-semibold text-brand-text">Cỡ hiển thị web</Text>
              <View className="flex-row gap-2">
                {WEB_DISPLAY_SIZES.map(size => (
                  <Pressable key={size} accessibilityRole="button" accessibilityState={{ selected: webDisplaySize === size }}
                    onPress={() => { saveWebDisplaySize(user.id, size); setWebDisplaySize(size); }}
                    className={'rounded-lg px-3 py-2 ' + (webDisplaySize === size ? 'bg-brand-primary' : 'bg-slate-100')}>
                    <Text className={'text-xs font-bold ' + (webDisplaySize === size ? 'text-white' : 'text-brand-primary')}>{size}%</Text>
                  </Pressable>
                ))}
              </View>
            </View>
            <View className="flex-row flex-wrap items-center justify-between gap-3">
              <Text className="text-sm font-semibold text-brand-text">Màu chủ đạo</Text>
              <View className="flex-row items-center gap-3">
                <input aria-label="Màu chủ đạo" type="color" value={webColor}
                  onChange={event => { saveWebColor(user.id, event.target.value); setWebColor(event.target.value); }}
                  style={{ width: 44, height: 32, border: '1px solid #CBD5E1', background: '#FFFFFF', borderRadius: 6, cursor: 'pointer' }} />
                <Pressable accessibilityRole="button" onPress={() => { saveWebColor(user.id, DEFAULT_WEB_COLOR); setWebColor(DEFAULT_WEB_COLOR); }}>
                  <Text className="text-xs font-bold text-brand-primary">Màu mặc định</Text>
                </Pressable>
              </View>
            </View>
          </View>
        )}

        {/* Preferences Section */}
        <View
          style={{
            backgroundColor: WEB_THEME.card,
            borderRadius: 20,
            padding: 20,
            borderWidth: 1,
            borderColor: 'rgba(27,36,32,0.08)',
            marginBottom: 24,
            gap: 14,
          }}
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, maxWidth: '100%' }}>
              <Heart size={18} color={WEB_THEME.accent} />
              <Text style={{ flexShrink: 1, fontFamily: 'BeVietnamPro_700Bold', fontSize: 16, color: '#1B2420' }}>
                Sở Thích Du Lịch ({userPrefs.length})
              </Text>
            </View>

            <Pressable
              onPress={handleSavePreferences}
              disabled={savingPrefs}
              style={({ pressed }) => [{
                paddingHorizontal: 14,
                paddingVertical: 7,
                minHeight: 44,
                justifyContent: 'center',
                borderRadius: 100,
                backgroundColor: WEB_THEME.primary,
                opacity: pressed || savingPrefs ? 0.8 : 1,
              }]}
            >
              <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 12, color: '#FFFFFF' }}>
                {savingPrefs ? 'Đang lưu...' : 'Lưu sở thích'}
              </Text>
            </Pressable>
          </View>

          <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#6E7B70' }}>
            Chọn hoặc tự nhập thêm các sở thích cá nhân để Gemini AI cá nhân hóa chuyến đi cho bạn:
          </Text>

          {/* Preset 18 Tags Grid */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {PREFERENCE_OPTIONS.map((opt) => {
              const isSelected = userPrefs.includes(opt.label);
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => togglePreference(opt.label)}
                  style={({ pressed }) => [{
                    opacity: pressed ? 0.8 : 1,
                  }]}
                >
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      paddingHorizontal: 14,
                      paddingVertical: 8,
                      borderRadius: 20,
                      backgroundColor: isSelected ? WEB_THEME.primary : '#F1F5F9',
                      borderWidth: 1.5,
                      borderColor: isSelected ? WEB_THEME.primary : '#E2E8F0',
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: isSelected ? 'BeVietnamPro_700Bold' : 'BeVietnamPro_600SemiBold',
                        fontSize: 12.5,
                        fontWeight: isSelected ? '700' : '600',
                        color: isSelected ? '#FFFFFF' : '#1E293B',
                      }}
                    >
                      {opt.label}
                    </Text>
                  </View>
                </Pressable>
              );
            })}

            {/* Custom User Added Tags */}
            {userPrefs
              .filter((p) => !PREFERENCE_OPTIONS.some((opt) => opt.label === p))
              .map((customTag, idx) => (
                <Pressable
                  key={idx}
                  onPress={() => togglePreference(customTag)}
                  style={({ pressed }) => [{
                    opacity: pressed ? 0.8 : 1,
                  }]}
                >
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      paddingHorizontal: 14,
                      paddingVertical: 8,
                      borderRadius: 20,
                      backgroundColor: WEB_THEME.accent,
                      borderWidth: 1.5,
                      borderColor: '#EA580C',
                    }}
                  >
                    <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 12.5, color: '#FFFFFF' }}>
                      ✨ {customTag} ✕
                    </Text>
                  </View>
                </Pressable>
              ))}
          </View>

          {/* Custom Tag Input */}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
            <TextInput
              value={customPrefInput}
              onChangeText={setCustomPrefInput}
              placeholder="Tự nhập sở thích riêng (VD: Bắn cung, Nông trại...)"
              style={{
                flex: 1,
                backgroundColor: '#FBF5EA',
                borderWidth: 1,
                borderColor: 'rgba(27,36,32,0.12)',
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: 7,
                fontFamily: 'BeVietnamPro_400Regular',
                fontSize: 13,
                color: '#1B2420',
              }}
            />
            <Pressable
              onPress={handleAddCustomPreference}
              disabled={!customPrefInput.trim()}
              style={({ pressed }) => [{
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 10,
                backgroundColor: WEB_THEME.accent,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed || !customPrefInput.trim() ? 0.7 : 1,
              }]}
            >
              <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 12, color: '#FFFFFF' }}>
                + Thêm
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Tab Switcher: Chuyến Đi & Bài Đánh Giá */}
        <View style={{ flexDirection: 'row', gap: 10, marginBottom: 16 }}>
          <Pressable
            testID="tab-profile-trips"
            onPress={() => setActiveTab('trips')}
            style={{
              flex: 1,
              paddingVertical: 12,
              borderRadius: 14,
              backgroundColor: activeTab === 'trips' ? WEB_THEME.primary : '#FFFFFF',
              borderWidth: 1,
              borderColor: activeTab === 'trips' ? WEB_THEME.primary : 'rgba(27,36,32,0.1)',
              alignItems: 'center',
              cursor: 'pointer' as any,
            }}
          >
            <Text
              style={{
                fontFamily: 'BeVietnamPro_700Bold',
                fontSize: 13,
                color: activeTab === 'trips' ? '#FFFFFF' : '#1B2420',
              }}
            >
              🗺️ Chuyến Đi ({trips.length})
            </Text>
          </Pressable>

          <Pressable
            testID="tab-profile-posts"
            onPress={() => setActiveTab('posts')}
            style={{
              flex: 1,
              paddingVertical: 12,
              borderRadius: 14,
              backgroundColor: activeTab === 'posts' ? WEB_THEME.primary : '#FFFFFF',
              borderWidth: 1,
              borderColor: activeTab === 'posts' ? WEB_THEME.primary : 'rgba(27,36,32,0.1)',
              alignItems: 'center',
              cursor: 'pointer' as any,
            }}
          >
            <Text
              style={{
                fontFamily: 'BeVietnamPro_700Bold',
                fontSize: 13,
                color: activeTab === 'posts' ? '#FFFFFF' : '#1B2420',
              }}
            >
              ✍️ Bài Đánh Giá ({myPosts.length})
            </Text>
          </Pressable>
        </View>

        {/* TAB 1: Danh Sách Chuyến Đi */}
        {activeTab === 'trips' && (
          <View style={{ marginBottom: 16 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 14 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, maxWidth: '100%' }}>
                <MapPin size={18} color={WEB_THEME.primary} />
                <Text style={{ flexShrink: 1, fontFamily: 'BeVietnamPro_700Bold', fontSize: 16, color: '#1B2420' }}>
                  Danh Sách Chuyến Đi ({trips.length})
                </Text>
              </View>

              <Pressable
                onPress={() => router.push('/chuyen-di/moi' as any)}
                style={({ pressed }) => [{ opacity: pressed ? 0.8 : 1 }]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, minHeight: 44, borderRadius: 100, backgroundColor: WEB_THEME.primary }}>
                  <Sparkles size={13} color="#FFFFFF" />
                  <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 12, color: '#FFFFFF' }}>Tạo Mới</Text>
                </View>
              </Pressable>
            </View>

            {loadingTrips ? (
              <PageSkeleton rows={2} showHeader={false} label="Đang tải chuyến đi của bạn" testID="skeleton-profile-trips" />
            ) : trips.length === 0 ? (
              <View
                style={{
                  backgroundColor: WEB_THEME.card,
                  borderRadius: 16,
                  padding: 24,
                  alignItems: 'center',
                  borderWidth: 1,
                  borderColor: 'rgba(27,36,32,0.08)',
                }}
              >
                <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 14, color: '#6E7B70', textAlign: 'center', marginBottom: 12 }}>
                  Bạn chưa khởi tạo chuyến đi nào. Hãy bắt đầu lên kế hoạch ngay!
                </Text>
                <Pressable
                  onPress={() => router.push('/chuyen-di/moi' as any)}
                  style={{ paddingHorizontal: 20, paddingVertical: 10, borderRadius: 100, backgroundColor: WEB_THEME.primary }}
                >
                  <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 13, color: '#FFFFFF' }}>Tạo chuyến đi đầu tiên</Text>
                </Pressable>
              </View>
            ) : (
              <View style={{ gap: 12 }}>
                {trips.map((trip) => (
                  <Pressable
                    key={trip.id}
                    onPress={() => router.push(`/chuyen-di/${trip.id}` as any)}
                    style={({ pressed }) => [{
                      backgroundColor: WEB_THEME.card,
                      borderRadius: 16,
                      padding: 16,
                      borderWidth: 1,
                      borderColor: 'rgba(27,36,32,0.08)',
                      opacity: pressed ? 0.9 : 1,
                      transform: [{ scale: pressed ? 0.99 : 1 }],
                    }]}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 15, color: '#1B2420' }}>
                          {trip.title || `Chuyến đi ${trip.destination_city}`}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <MapPin size={13} color="#6E7B70" />
                            <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#6E7B70' }}>
                              {trip.destination_city}
                            </Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <Calendar size={13} color="#6E7B70" />
                            <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#6E7B70' }}>
                              {trip.start_date} - {trip.end_date}
                            </Text>
                          </View>
                        </View>
                      </View>

                      <ChevronRight size={18} color="#6E7B70" />
                    </View>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        )}

        {/* TAB 2: Danh Sách Bài Đánh Giá Đã Đăng */}
        {activeTab === 'posts' && (
          <View style={{ marginBottom: 16 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Star size={18} color={WEB_THEME.accent} fill={WEB_THEME.accent} />
                <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 16, color: '#1B2420' }}>
                  Bài Đánh Giá Của Bạn ({myPosts.length})
                </Text>
              </View>

              <Pressable
                testID="btn-profile-create-post"
                onPress={() => setShowCreatePostModal(true)}
                style={({ pressed }) => [{ opacity: pressed ? 0.8 : 1 }]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 100, backgroundColor: WEB_THEME.primary }}>
                  <Plus size={13} color="#FFFFFF" />
                  <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 12, color: '#FFFFFF' }}>Đăng Bài Mới</Text>
                </View>
              </Pressable>
            </View>

            {loadingPosts ? (
              <PageSkeleton rows={2} showHeader={false} label="Đang tải bài đăng của bạn" testID="skeleton-profile-posts" />
            ) : myPosts.length === 0 ? (
              <View
                style={{
                  backgroundColor: WEB_THEME.card,
                  borderRadius: 16,
                  padding: 28,
                  alignItems: 'center',
                  borderWidth: 1,
                  borderColor: 'rgba(27,36,32,0.08)',
                  gap: 10,
                }}
              >
                <Text style={{ fontSize: 32 }}>✍️</Text>
                <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 15, color: '#1B2420' }}>
                  Bạn chưa đăng bài đánh giá nào
                </Text>
                <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 13, color: '#6E7B70', textAlign: 'center', maxWidth: 400 }}>
                  Hãy đóng góp đánh giá về các khách sạn, quán ăn, quán cà phê hoặc điểm tham quan bạn từng trải nghiệm để hỗ trợ cộng đồng ViVu!
                </Text>
                <Pressable
                  onPress={() => setShowCreatePostModal(true)}
                  style={{ paddingHorizontal: 20, paddingVertical: 10, borderRadius: 100, backgroundColor: WEB_THEME.primary, marginTop: 4 }}
                >
                  <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 13, color: '#FFFFFF' }}>Đăng bài đầu tiên ngay</Text>
                </Pressable>
              </View>
            ) : (
              <View style={{ gap: 14 }}>
                {myPosts.map((post) => {
                  const catMeta = POST_CATEGORIES.find((c) => c.id === post.category) || {
                    id: 'other',
                    label: 'Khác',
                    icon: '🏷️',
                    color: '#6B7280',
                    bg: '#F3F4F6',
                  };

                  return (
                    <View
                      key={post.id}
                      style={{
                        backgroundColor: WEB_THEME.card,
                        borderRadius: 18,
                        padding: 18,
                        borderWidth: 1,
                        borderColor: 'rgba(27,36,32,0.08)',
                        gap: 12,
                      }}
                    >
                      {/* Place & Delete */}
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <View style={{ flex: 1, gap: 4 }}>
                          <Text style={{ fontFamily: 'Lora_700Bold', fontSize: 17, color: '#1B2420' }}>
                            {post.place_name}
                          </Text>
                          {post.created_at && (
                            <Text style={{ fontFamily: 'BeVietnamPro_400Regular', fontSize: 12, color: '#94A3B8' }}>
                              {formatRelativeTime(post.created_at)}
                            </Text>
                          )}

                          {/* 2 Tags Bắt Buộc */}
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#E0F2FE', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                              <MapPin size={11} color={WEB_THEME.primary} />
                              <Text style={{ fontSize: 11, fontWeight: '700', color: WEB_THEME.primary }}>
                                {post.province}
                              </Text>
                            </View>

                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: catMeta.bg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                              <Text style={{ fontSize: 11 }}>{catMeta.icon}</Text>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: catMeta.color }}>
                                {catMeta.label}
                              </Text>
                            </View>

                            <View style={{ backgroundColor: post.place_status === 'closed' ? '#FEE2E2' : '#F0FDF4', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                              <Text style={{ fontSize: 10, fontWeight: '700', color: post.place_status === 'closed' ? '#991B1B' : '#166534' }}>
                                {post.place_status === 'closed' ? '🔴 Đã đóng cửa' : '🟢 Đang hoạt động'}
                              </Text>
                            </View>
                          </View>
                        </View>

                        <Pressable
                          onPress={() => setPostToDelete({ id: post.id, place_name: post.place_name })}
                          style={{ padding: 6, cursor: 'pointer' as any }}
                        >
                          <Trash2 size={16} color="#DC2626" />
                        </Pressable>
                      </View>

                      {/* Stars & Cost */}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={{ flexDirection: 'row', gap: 2 }}>
                          {[1, 2, 3, 4, 5].map((s) => (
                            <Star
                              key={s}
                              size={14}
                              color={s <= post.rating ? '#F59E0B' : '#CBD5E1'}
                              fill={s <= post.rating ? '#F59E0B' : 'none'}
                            />
                          ))}
                        </View>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#B45309' }}>
                          {post.rating}.0 / 5.0
                        </Text>
                        {post.cost_per_person > 0 && (
                          <Text style={{ fontSize: 12, color: '#475569', marginLeft: 8 }}>
                            · 💰 ~{Number(post.cost_per_person).toLocaleString('vi-VN')} đ / người
                          </Text>
                        )}
                      </View>

                      {/* Content */}
                      <Text style={{ fontSize: 13, color: '#334155', lineHeight: 20 }}>
                        {post.content}
                      </Text>

                      {/* Aspects */}
                      {post.aspects && (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                          {post.aspects.quality && (
                            <View style={{ backgroundColor: '#F8FAFC', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, borderWidth: 1, borderColor: '#E2E8F0' }}>
                              <Text style={{ fontSize: 10, color: '#475569' }}>💎 {post.aspects.quality}</Text>
                            </View>
                          )}
                          {post.aspects.service && (
                            <View style={{ backgroundColor: '#F8FAFC', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, borderWidth: 1, borderColor: '#E2E8F0' }}>
                              <Text style={{ fontSize: 10, color: '#475569' }}>🛎️ {post.aspects.service}</Text>
                            </View>
                          )}
                          {post.aspects.atmosphere && (
                            <View style={{ backgroundColor: '#F8FAFC', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, borderWidth: 1, borderColor: '#E2E8F0' }}>
                              <Text style={{ fontSize: 10, color: '#475569' }}>🌿 {post.aspects.atmosphere}</Text>
                            </View>
                          )}
                          {post.aspects.parking && (
                            <View style={{ backgroundColor: '#F8FAFC', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, borderWidth: 1, borderColor: '#E2E8F0' }}>
                              <Text style={{ fontSize: 10, color: '#475569' }}>🚗 {post.aspects.parking}</Text>
                            </View>
                          )}
                        </View>
                      )}

                      {/* Media Thumbnails */}
                      {post.media_urls && post.media_urls.length > 0 && (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                          {post.media_urls.map((url: string, i: number) => (
                            <Pressable
                              key={i}
                              onPress={() => setPreviewGallery({ images: post.media_urls, activeIndex: i })}
                              style={{
                                width: 72,
                                height: 72,
                                borderRadius: 10,
                                overflow: 'hidden',
                                borderWidth: 1,
                                borderColor: '#E2E8F0',
                                cursor: 'pointer' as any,
                              }}
                            >
                              <Image
                                source={{ uri: url }}
                                style={{ width: '100%', height: '100%' }}
                                resizeMode="cover"
                              />
                            </Pressable>
                          ))}
                        </View>
                      )}

                      {/* Google Maps Link Button */}
                      {post.google_maps_url ? (
                        <Pressable
                          onPress={() => {
                            if (Platform.OS === 'web') {
                              window.open(post.google_maps_url, '_blank');
                            } else {
                              Linking.openURL(post.google_maps_url);
                            }
                          }}
                          style={({ pressed }) => [{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            alignSelf: 'flex-start',
                            backgroundColor: '#F0FDF4',
                            borderWidth: 1,
                            borderColor: '#BBF7D0',
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 6,
                            marginTop: 4,
                            cursor: 'pointer' as any,
                            opacity: pressed ? 0.8 : 1,
                          }]}
                        >
                          <ExternalLink size={13} color="#166534" />
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#166534' }}>
                            Xem trên Google Maps
                          </Text>
                        </Pressable>
                      ) : null}

                      {/* Reaction and Comments Count Summary */}
                      {((post.reactions?.total || 0) > 0 || (post.comments_count || 0) > 0) && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#F1F5F9' }}>
                          {(post.reactions?.total || 0) > 0 && (
                            <Pressable 
                              onPress={() => setShowReactionsModalFor({ id: post.id, total: post.reactions.total })}
                              style={({ pressed }) => [{
                                flexDirection: 'row', alignItems: 'center', gap: 4,
                                opacity: pressed ? 0.6 : 1,
                                cursor: 'pointer' as any
                              }]}
                            >
                              <ThumbsUp size={13} color="#1877F2" />
                              <Text style={{ fontSize: 11, fontWeight: '600', color: '#64748B' }}>
                                {post.reactions.total} cảm xúc
                              </Text>
                            </Pressable>
                          )}
                          {(post.comments_count || 0) > 0 && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                              <MessageSquare size={13} color="#64748B" />
                              <Text style={{ fontSize: 11, fontWeight: '600', color: '#64748B' }}>
                                {post.comments_count} bình luận
                              </Text>
                            </View>
                          )}
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* Nút Đăng xuất */}
        <View style={{ marginTop: 20, marginBottom: 4, alignItems: 'center' }}>
          <Pressable
            testID="btn-profile-bottom-signout"
            onPress={signOut}
            style={({ pressed }) => [{
              opacity: pressed ? 0.7 : 1,
              cursor: 'pointer' as any,
            }]}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingVertical: 10,
                paddingHorizontal: 20,
                borderRadius: 12,
                backgroundColor: '#FEF2F2',
                borderWidth: 1,
                borderColor: '#FECACA',
              }}
            >
              <LogOut size={16} color="#DC2626" />
              <Text style={{ fontFamily: 'BeVietnamPro_700Bold', fontSize: 13, color: '#DC2626' }}>
                Đăng xuất
              </Text>
            </View>
          </Pressable>
        </View>

        {/* Badge phiên bản app */}
        <View style={{ alignItems: 'center', marginTop: 24, marginBottom: 16 }}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B' }}>
            ViVu Planner • Phiên bản v1.0.1 (Build 8)
          </Text>
          <Text style={{ fontSize: 10.5, color: '#94A3B8', marginTop: 2 }}>
            Đã cập nhật tính năng Giỏ hàng 3/4, Bản đồ số & Sửa lỗi Realtime
          </Text>
        </View>
      </ScrollView>

      {/* Modal Đăng Bài */}
      <CreatePostModal
        visible={showCreatePostModal}
        onClose={() => setShowCreatePostModal(false)}
        onSuccess={() => {
          loadMyPosts();
        }}
      />

      {/* Modal Xem Bộ Sưu Tập Ảnh */}
      {previewGallery && (
        <Modal visible={!!previewGallery} transparent animationType="fade" onRequestClose={() => setPreviewGallery(null)}>
          <View
            style={{
              flex: 1,
              backgroundColor: 'rgba(0,0,0,0.92)',
              justifyContent: 'center',
              alignItems: 'center',
              padding: 16,
            }}
          >
            {/* Top Toolbar */}
            <View
              style={{
                position: 'absolute',
                top: 20,
                left: 20,
                right: 20,
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                zIndex: 10,
              }}
            >
              <View style={{ backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20 }}>
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}>
                  Ảnh {previewGallery.activeIndex + 1} / {previewGallery.images.length}
                </Text>
              </View>

              <Pressable
                onPress={() => setPreviewGallery(null)}
                style={{
                  backgroundColor: 'rgba(255,255,255,0.25)',
                  borderRadius: 20,
                  padding: 8,
                  cursor: 'pointer' as any,
                }}
              >
                <X size={20} color="#FFFFFF" />
              </Pressable>
            </View>

            {/* Main Image with Navigation Arrows */}
            <View style={{ width: '100%', maxWidth: 900, height: '70%', justifyContent: 'center', alignItems: 'center', position: 'relative' }}>
              <Image
                source={{ uri: previewGallery.images[previewGallery.activeIndex] }}
                style={{ width: '100%', height: '100%', borderRadius: 12 }}
                resizeMode="contain"
              />

              {/* Prev Button */}
              {previewGallery.images.length > 1 && (
                <Pressable
                  onPress={() =>
                    setPreviewGallery((prev) =>
                      prev ? { ...prev, activeIndex: (prev.activeIndex - 1 + prev.images.length) % prev.images.length } : null
                    )
                  }
                  style={{
                    position: 'absolute',
                    left: 12,
                    backgroundColor: 'rgba(0,0,0,0.6)',
                    borderRadius: 30,
                    padding: 10,
                    cursor: 'pointer' as any,
                  }}
                >
                  <ChevronLeft size={24} color="#FFFFFF" />
                </Pressable>
              )}

              {/* Next Button */}
              {previewGallery.images.length > 1 && (
                <Pressable
                  onPress={() =>
                    setPreviewGallery((prev) =>
                      prev ? { ...prev, activeIndex: (prev.activeIndex + 1) % prev.images.length } : null
                    )
                  }
                  style={{
                    position: 'absolute',
                    right: 12,
                    backgroundColor: 'rgba(0,0,0,0.6)',
                    borderRadius: 30,
                    padding: 10,
                    cursor: 'pointer' as any,
                  }}
                >
                  <ChevronRight size={24} color="#FFFFFF" />
                </Pressable>
              )}
            </View>

            {/* Bottom Thumbnail Strip */}
            {previewGallery.images.length > 1 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingHorizontal: 16, marginTop: 16 }}
                style={{ maxHeight: 70 }}
              >
                {previewGallery.images.map((img, i) => (
                  <Pressable
                    key={i}
                    onPress={() => setPreviewGallery((prev) => (prev ? { ...prev, activeIndex: i } : null))}
                    style={{
                      width: 60,
                      height: 60,
                      borderRadius: 8,
                      overflow: 'hidden',
                      borderWidth: 2,
                      borderColor: previewGallery.activeIndex === i ? '#3B82F6' : 'transparent',
                      opacity: previewGallery.activeIndex === i ? 1 : 0.6,
                      cursor: 'pointer' as any,
                    }}
                  >
                    <Image source={{ uri: img }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </Modal>
      )}

      {/* Modal Xác Nhận Xóa Bài */}
      {postToDelete && (
        <ConfirmModal
          visible={!!postToDelete}
          title="Xác nhận xóa bài đánh giá"
          message={`Bạn có chắc chắn muốn xóa bài đánh giá về "${postToDelete.place_name}" không?`}
          isDestructive
          onConfirm={async () => {
            if (postToDelete) {
              try {
                await api.delete(`/posts/${postToDelete.id}`);
                setMyPosts((prev) => prev.filter((p) => p.id !== postToDelete.id));
                setPostToDelete(null);
              } catch (err: any) {
                notify.error(err.response?.data?.error || 'Không thể xóa bài đánh giá');
                setPostToDelete(null);
              }
            }
          }}
          onCancel={() => setPostToDelete(null)}
        />
      )}

      {/* Modal Chỉnh Sửa Hồ Sơ */}
      <EditProfileModal
        visible={showEditProfileModal}
        onClose={() => setShowEditProfileModal(false)}
        onSuccess={refreshProfile}
        profile={profile}
        user={user}
      />

      {/* Modal Đổi Mật Khẩu với Xác Minh OTP Email */}
      <ChangePasswordModal
        visible={showChangePasswordModal}
        onClose={() => setShowChangePasswordModal(false)}
        email={user?.email || ''}
      />

      {/* Modal Danh sách cảm xúc */}
      <ReactionsListModal
        visible={!!showReactionsModalFor}
        onClose={() => setShowReactionsModalFor(null)}
        postId={showReactionsModalFor?.id || null}
        totalReactions={showReactionsModalFor?.total}
      />
    </View>
  );
}
