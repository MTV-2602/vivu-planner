import { useState, useEffect, useCallback, createContext, useContext, createElement, type ReactNode } from 'react';
import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, getRoleFromToken } from '../lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserRole, isUserPremium, getSiteOrigin } from '../constants';
import { clearCache } from '../lib/cache';
import { api } from '../lib/api';
import notify from '../lib/notify';

WebBrowser.maybeCompleteAuthSession();

export interface UserProfile {
  id:            string;
  full_name:     string;
  avatar_url:    string | null;
  phone:         string | null;
  role:          UserRole;
  is_premium:    boolean;
  premium_until: string | null;
  quota_total:   number;
  quota_used:    number;
  pro_trial_granted?: boolean;
  preferences?:  string[];
}

export interface AuthState {
  session:   Session | null;
  user:      User | null;
  profile:   UserProfile | null;
  isAdmin:   boolean;
  isPremium: boolean;
  loading:   boolean;
  isGoogleLinked: boolean;
  googleIdentityEmail: string | null;
  signOut:   () => Promise<void>;
  refreshProfile: () => Promise<void>;
  linkGoogleAccount: () => Promise<void>;
  unlinkGoogleAccount: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/**
 * Đọc trạng thái xác thực dùng chung từ AuthProvider (chỉ 1 phiên lắng nghe auth cho toàn app).
 */
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth phải được dùng bên trong <AuthProvider>');
  }
  return ctx;
}

/**
 * Provider quản lý session/profile tập trung — mount một lần ở app/_layout.tsx
 * (bên trong QueryClientProvider để có thể xóa cache truy vấn khi đăng xuất).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const value = useAuthState();
  return createElement(AuthContext.Provider, { value }, children);
}

function useAuthState(): AuthState {
  const queryClient = useQueryClient();
  const [session, setSession]   = useState<Session | null>(null);
  const [profile, setProfile]   = useState<UserProfile | null>(null);
  const [loading, setLoading]   = useState(true);

  const fetchProfile = useCallback(async (userId: string) => {
    try {
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      const { data: userData } = await supabase.auth.getUser();
      const meta = userData?.user?.user_metadata || {};
      const refreshedUser = userData?.user;
      if (refreshedUser?.id === userId) {
        setSession(current => current?.user.id === userId ? { ...current, user: refreshedUser } : current);
      }

      if (data) {
        setProfile({
          ...data,
          preferences: data.preferences || meta.preferences || [],
        });
      } else {
        const user = userData.user;
        if (user) {
          const details = {
            id: user.id,
            full_name: user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split('@')[0] || 'Người dùng ViVu',
            avatar_url: user.user_metadata?.avatar_url || user.user_metadata?.picture || null,
            phone: null,
          };
          await supabase.from('profiles').upsert(details, { ignoreDuplicates: true });
          const { data: stored } = await supabase.from('profiles').select('*').eq('id', user.id).maybeSingle();
          setProfile(stored ?? {
            ...details,
            role: UserRole.USER,
            is_premium: false,
            premium_until: null,
            quota_total: 3,
            quota_used: 0,
            pro_trial_granted: false,
          });
        } else {
          setProfile(null);
        }
      }
    } catch {
      setProfile(null);
    }
  }, []);

  useEffect(() => {
    // Lay session ban dau
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      if (session?.user) {
        fetchProfile(session.user.id).finally(() => setLoading(false));
      } else {
        setLoading(false);
      }
    });

    // Lang nghe thay doi auth state
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        setSession(session);
        if (session?.user) {
          // Auth initialization waits for this callback; profile requests must run after it returns.
          setTimeout(() => {
            fetchProfile(session.user.id).finally(() => setLoading(false));
          }, 0);
        } else {
          setProfile(null);
          setLoading(false);
        }
      }
    );

    return () => subscription.unsubscribe();
  }, [fetchProfile]);

  // Tu dong kiem tra va huy lien ket neu email Google khong trung khop voi email dang ky
  useEffect(() => {
    if (!session?.user) return;
    const user = session.user;
    const rawGoogleIdentity = user.identities?.find((i: any) => i.provider === 'google');
    if (rawGoogleIdentity && user.email) {
      const gEmail = ((rawGoogleIdentity.identity_data as any)?.email || (rawGoogleIdentity as any).email || '').toLowerCase();
      const pEmail = user.email.toLowerCase();
      if (gEmail && pEmail && gEmail !== pEmail) {
        // Huy lien ket tren Supabase server vi email khong trung khop
        supabase.auth.unlinkIdentity(rawGoogleIdentity).then(async ({ error }) => {
          if (error) throw error;
          const message = 'Hãy chọn tài khoản Google có cùng email đăng ký ViVu.';
          notify.error(message);
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(
              'vivu_link_error',
              `Email tài khoản Google (${gEmail}) không trùng khớp với Email đăng ký (${pEmail}) của bạn!`
            );
          }
          // Refetch user data tu Supabase
          const { data: userData } = await supabase.auth.getUser();
          if (userData?.user) {
            setSession((prev) => prev ? { ...prev, user: userData.user } : prev);
          }
        }).catch((err) => {
          console.warn('[useAuth] Unlink mismatched Google identity error:', err);
        });
      }
    }
  }, [session]);

  // Read Google identity status with strict email matching check
  const rawGoogleIdentity = session?.user?.identities?.find((i: any) => i.provider === 'google');
  const rawGoogleEmail = rawGoogleIdentity ? ((rawGoogleIdentity.identity_data as any)?.email || (rawGoogleIdentity as any).email || '').toLowerCase() : '';
  const currentPrimaryEmail = session?.user?.email ? session.user.email.toLowerCase() : '';

  const isEmailMatching = !!(rawGoogleEmail && currentPrimaryEmail && rawGoogleEmail === currentPrimaryEmail);
  const isGoogleLinked = !!(rawGoogleIdentity && isEmailMatching);
  const googleIdentityEmail = isGoogleLinked ? rawGoogleEmail : null;

  // isAdmin: doc tu profile.role hoac JWT claim user_role
  const isAdmin = (() => {
    if (profile?.role === UserRole.ADMIN) return true;
    if (!session?.access_token) return false;
    return getRoleFromToken(session.access_token) === UserRole.ADMIN;
  })();

  const isPremium = isUserPremium(profile);
  const sessionUserId = session?.user.id;
  const trial = useQuery({
    queryKey: ['google-pro-trial', sessionUserId],
    queryFn: async ({ signal }) => (await api.post<{
      status: 'granted' | 'already_granted' | 'google_required' | 'google_used' | 'ineligible';
    }>('/auth/google-pro-trial', {}, { signal })).data,
    enabled: Boolean(sessionUserId && isGoogleLinked && !isAdmin),
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const trialStatus = trial.data?.status;
  useEffect(() => {
    if (!sessionUserId || !isGoogleLinked) return;
    if (trialStatus === 'granted') {
      notify.success('Liên kết Google thành công. Bạn đã nhận 1 lượt ViVu Pro!');
      void fetchProfile(sessionUserId);
      void queryClient.invalidateQueries({ queryKey: ['payment-status', sessionUserId] });
      void queryClient.invalidateQueries({ queryKey: ['notification-inbox', sessionUserId] });
    } else if (trialStatus === 'google_used') {
      notify.info('Tài khoản Google này đã từng nhận lượt ViVu Pro dùng thử.');
    }
  }, [fetchProfile, isGoogleLinked, queryClient, sessionUserId, trialStatus]);

  const signOut = async () => {
    await supabase.auth.signOut();
    setSession(null);
    setProfile(null);
    // Xóa dữ liệu của người dùng trước để tránh lộ sang tài khoản kế tiếp
    await clearCache();
    queryClient.clear();
  };

  const refreshProfile = async () => {
    if (session?.user) await fetchProfile(session.user.id);
  };

  const refreshSession = async () => {
    const { data: userData } = await supabase.auth.getUser();
    if (userData?.user) {
      setSession((prev) => (prev ? { ...prev, user: userData.user } : prev));
      await fetchProfile(userData.user.id);
    } else {
      const { data: { session: updatedSession } } = await supabase.auth.getSession();
      setSession(updatedSession);
    }
  };

  const linkGoogleAccount = async () => {
    const origin = getSiteOrigin();
    const redirectTo = Platform.OS === 'web'
      ? `${origin}/dang-nhap`
      : Linking.createURL('dang-nhap');

    const { data, error } = await supabase.auth.linkIdentity({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect: Platform.OS !== 'web',
        queryParams: {
          access_type: 'offline',
          prompt: 'consent',
        },
      },
    });
    if (error) throw error;

    if (Platform.OS !== 'web' && data?.url) {
      const res = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
      if (res.type === 'success' && res.url) {
        const parsed = Linking.parse(res.url);
        const fragment = new URLSearchParams(res.url.split('#')[1] ?? '');
        const callbackError = parsed.queryParams?.error_description ?? fragment.get('error_description')
          ?? parsed.queryParams?.error ?? fragment.get('error');
        if (callbackError) throw new Error(String(callbackError));
        const code = parsed.queryParams?.code;
        const accessToken = fragment.get('access_token');
        const refreshToken = fragment.get('refresh_token');
        if (typeof code === 'string') {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw error;
        } else if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
          if (error) throw error;
        }
      }
      await refreshSession();
    }
  };

  const unlinkGoogleAccount = async () => {
    const identityToUnlink = session?.user?.identities?.find((i: any) => i.provider === 'google');
    if (identityToUnlink) {
      const { error } = await supabase.auth.unlinkIdentity(identityToUnlink);
      if (error) throw error;
      const { data: { session: updatedSession } } = await supabase.auth.getSession();
      setSession(updatedSession);
    }
  };

  return {
    session,
    user:    session?.user ?? null,
    profile,
    isAdmin,
    isPremium,
    loading,
    isGoogleLinked,
    googleIdentityEmail,
    signOut,
    refreshProfile,
    linkGoogleAccount,
    unlinkGoogleAccount,
  };
}
