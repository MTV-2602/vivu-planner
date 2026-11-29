import { useState, useEffect, useRef } from 'react';
import {
  View, Text, TextInput, Pressable, ScrollView,
  ActivityIndicator, KeyboardAvoidingView, Platform, useWindowDimensions,
  Modal, StyleSheet,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import Svg, { Path } from 'react-native-svg';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Compass, Sparkles, AlertCircle, ArrowRight, Check, KeyRound, Mail, X, CheckCircle2, Lock } from 'lucide-react-native';
import { supabase, decodeJwtRole } from '../lib/supabase';
import { api } from '../lib/api';
import { parseErrorMessage } from '../lib/error';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BRAND_COLORS, APP_ROUTES, UI_BREAKPOINTS, UserRole, getSiteOrigin } from '../constants';
import { consumePendingRedirect } from '../lib/redirect';
import Turnstile, {
  TurnstileRef,
  getTurnstileSiteKey,
  isSignupSubmissionAllowed,
  buildSupabaseSignUpOptions,
  buildSupabaseSignInOptions,
} from './Turnstile';

WebBrowser.maybeCompleteAuthSession();

const GoogleIcon = () => (
  <Svg width="18" height="18" viewBox="0 0 24 24">
    <Path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
    <Path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
    <Path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
    <Path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
  </Svg>
);

const F = {
  loraRegular: 'Lora_400Regular' as const,
  loraBold: 'Lora_700Bold' as const,
  regular: 'BeVietnamPro_400Regular' as const,
  semiBold: 'BeVietnamPro_600SemiBold' as const,
  bold: 'BeVietnamPro_700Bold' as const,
};

const styles = StyleSheet.create({
  submitBtn: {
    marginTop: 24,
    paddingVertical: 15,
    paddingHorizontal: 20,
    borderRadius: 14,
    backgroundColor: BRAND_COLORS.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    elevation: 3,
    shadowColor: BRAND_COLORS.accent,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
  },
  submitBtnText: {
    fontFamily: F.bold,
    fontSize: 15,
    color: '#FFFFFF',
  },
  googleBtn: {
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    elevation: 2,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 5,
  },
  googleBtnText: {
    fontFamily: F.semiBold,
    fontSize: 14,
    color: '#1B2420',
  },
});

interface Props {
  mode: 'signin' | 'signup';
}

export default function AuthScreen({ mode }: Props) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = Platform.OS === 'web' && width >= UI_BREAKPOINTS.DESKTOP;

  const [isSignUp, setIsSignUp] = useState(mode === 'signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [focused, setFocused] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileRef>(null);
  const turnstileSiteKey = getTurnstileSiteKey();
  const isMountedRef = useRef(true);
  const hasNavigatedRef = useRef(false);
  const { redirect: redirectParam } = useLocalSearchParams<{ redirect?: string }>();
  const exchangedCodesRef = useRef<Set<string>>(new Set());
  const isExchangingCodeRef = useRef<boolean>(false);
  const authHandledRef = useRef<boolean>(false);

  // Quên mật khẩu state
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [forgotStep, setForgotStep] = useState<'email' | 'otp' | 'newPassword'>('email');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotError, setForgotError] = useState('');
  const [forgotSuccess, setForgotSuccess] = useState('');

  // Xác thực OTP Đăng ký state
  const [showSignupOtpModal, setShowSignupOtpModal] = useState(false);
  const [signupOtpCode, setSignupOtpCode] = useState('');
  const [signupOtpLoading, setSignupOtpLoading] = useState(false);
  const [signupOtpError, setSignupOtpError] = useState('');
  const [signupOtpSuccess, setSignupOtpSuccess] = useState('');
  const [resendCountdown, setResendCountdown] = useState(60);
  const [canResend, setCanResend] = useState(false);

  useEffect(() => {
    let timer: any;
    // Chỉ tạo 1 interval khi modal mở và đang đếm ngược (không phụ thuộc giá trị đếm từng giây)
    if (showSignupOtpModal && !canResend) {
      timer = setInterval(() => {
        setResendCountdown((prev) => {
          if (prev <= 1) {
            setCanResend(true);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [showSignupOtpModal, canResend]);

  const handleConfirmSignupOtp = async () => {
    const trimmedOtp = signupOtpCode.trim();
    if (!trimmedOtp || trimmedOtp.length < 6) {
      setSignupOtpError('Vui lòng nhập đủ 6 chữ số mã xác thực OTP.');
      return;
    }
    setSignupOtpLoading(true);
    setSignupOtpError('');
    setSignupOtpSuccess('');
    try {
      let { data, error } = await supabase.auth.verifyOtp({
        email,
        token: trimmedOtp,
        type: 'signup',
      });
      if (error) {
        const fallback = await supabase.auth.verifyOtp({
          email,
          token: trimmedOtp,
          type: 'email',
        });
        if (fallback.error) {
          throw error;
        }
        data = fallback.data;
      }
      if (data.session) {
        setShowSignupOtpModal(false);
        let isAdmin = decodeJwtRole(data.session.access_token) === UserRole.ADMIN;
        if (!isAdmin && data.user?.id) {
          const { data: p } = await supabase.from('profiles').select('role').eq('id', data.user.id).maybeSingle();
          if (p?.role === UserRole.ADMIN) isAdmin = true;
        }
        await handleNavigateAfterAuth(isAdmin);
      } else {
        setShowSignupOtpModal(false);
        setInfoMsg('Xác thực tài khoản thành công! Vui lòng đăng nhập.');
        setIsSignUp(false);
      }
    } catch (err: any) {
      setSignupOtpError(parseErrorMessage(err, 'Mã xác thực không hợp lệ hoặc đã hết hạn.'));
    } finally {
      setSignupOtpLoading(false);
    }
  };

  const handleResendSignupOtp = async () => {
    if (!canResend || signupOtpLoading) return;
    setSignupOtpLoading(true);
    setSignupOtpError('');
    setSignupOtpSuccess('');
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email,
      });
      if (error) throw error;
      setSignupOtpSuccess('Mã OTP mới đã được gửi đến email của bạn.');
      setResendCountdown(60);
      setCanResend(false);
    } catch (err: any) {
      setSignupOtpError(parseErrorMessage(err, 'Không thể gửi lại mã OTP. Vui lòng thử lại sau.'));
    } finally {
      setSignupOtpLoading(false);
    }
  };

  const handleChangeEmailInSignupModal = () => {
    setShowSignupOtpModal(false);
    setSignupOtpCode('');
    setSignupOtpError('');
    setSignupOtpSuccess('');
  };

  const handleSendOtp = async () => {
    if (!forgotEmail || !forgotEmail.includes('@')) {
      setForgotError('Vui lòng nhập địa chỉ email hợp lệ.');
      return;
    }
    setForgotLoading(true);
    setForgotError('');
    setForgotSuccess('');
    try {
      const res = await api.post('/auth/forgot-password', { email: forgotEmail });
      setForgotSuccess(res.data.message || 'Mã OTP đã được gửi đến email của bạn.');
      setForgotStep('otp');
    } catch (err: any) {
      setForgotError(parseErrorMessage(err, 'Không thể gửi mã OTP.'));
    } finally {
      setForgotLoading(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!forgotOtp || forgotOtp.trim().length < 4) {
      setForgotError('Vui lòng nhập mã xác nhận OTP.');
      return;
    }
    setForgotLoading(true);
    setForgotError('');
    try {
      await api.post('/auth/verify-otp', { email: forgotEmail, otp: forgotOtp });
      setForgotSuccess('');
      setForgotStep('newPassword');
    } catch (err: any) {
      setForgotError(parseErrorMessage(err, 'Mã OTP không hợp lệ.'));
    } finally {
      setForgotLoading(false);
    }
  };

  const handleResetPassword = async () => {
    if (!forgotNewPassword || forgotNewPassword.length < 6) {
      setForgotError('Mật khẩu mới phải có ít nhất 6 ký tự.');
      return;
    }
    if (forgotNewPassword !== forgotConfirmPassword) {
      setForgotError('Mật khẩu xác nhận không khớp.');
      return;
    }
    setForgotLoading(true);
    setForgotError('');
    try {
      const res = await api.post('/auth/reset-password', {
        email: forgotEmail,
        otp: forgotOtp,
        newPassword: forgotNewPassword,
      });
      setShowForgotModal(false);
      setInfoMsg(res.data.message || 'Đặt lại mật khẩu thành công! Vui lòng đăng nhập.');
      setPassword('');
      setForgotEmail('');
      setForgotOtp('');
      setForgotNewPassword('');
      setForgotConfirmPassword('');
      setForgotStep('email');
    } catch (err: any) {
      setForgotError(parseErrorMessage(err, 'Lỗi đặt lại mật khẩu.'));
    } finally {
      setForgotLoading(false);
    }
  };

  const handleNavigateAfterAuth = async (isAdminUser: boolean) => {
    // Chỉ điều hướng 1 lần dù nhiều listener (onAuthStateChange/getSession/submit) cùng gọi
    if (hasNavigatedRef.current || !isMountedRef.current) return;
    hasNavigatedRef.current = true;
    if (isAdminUser) {
      router.replace(APP_ROUTES.ADMIN as any);
      return;
    }
    // Với người dùng thông thường: (auth)/_layout.tsx sẽ tự detect session mới và
    // gọi consumePendingRedirect → redirect đúng đích. AuthScreen không cần làm gì thêm.
    // Điều này tránh race condition: hai nơi cùng consume AsyncStorage key một lúc.
  };

  const processOAuthUrl = async (url: string): Promise<boolean> => {
    if (!isMountedRef.current || !url) return false;
    if (__DEV__) console.log('[Google Auth] Processing OAuth callback URL:', url);

    let code: string | null = null;
    let accessToken: string | null = null;
    let refreshToken: string | null = null;
    let error: string | null = null;
    let errorDescription: string | null = null;

    try {
      const qIdx = url.indexOf('?');
      const hIdx = url.indexOf('#');

      if (qIdx !== -1) {
        const qStr = hIdx !== -1 && hIdx > qIdx ? url.substring(qIdx + 1, hIdx) : url.substring(qIdx + 1);
        const qParams = new URLSearchParams(qStr);
        code = qParams.get('code');
        error = qParams.get('error');
        errorDescription = qParams.get('error_description') || qParams.get('error_message');
      }

      if (hIdx !== -1) {
        const hStr = url.substring(hIdx + 1);
        const hParams = new URLSearchParams(hStr);
        if (!accessToken) accessToken = hParams.get('access_token');
        if (!refreshToken) refreshToken = hParams.get('refresh_token');
        if (!code && hParams.get('code')) code = hParams.get('code');
        if (!error && hParams.get('error')) error = hParams.get('error');
        if (!errorDescription && (hParams.get('error_description') || hParams.get('error_message'))) {
          errorDescription = hParams.get('error_description') || hParams.get('error_message');
        }
      }
    } catch (parseErr) {
      console.warn('[Google Auth] URL parameter parsing error:', parseErr);
    }

    // 1. Process OAuth error query/hash parameters
    if (error) {
      console.warn('[Google Auth] OAuth error received:', error, errorDescription);
      authHandledRef.current = true;
      if (isMountedRef.current) {
        setGoogleLoading(false);
        let friendlyMsg = 'Đăng nhập bằng Google không thành công. Vui lòng thử lại sau.';
        if (error === 'access_denied') {
          friendlyMsg = 'Đăng nhập bằng Google đã bị hủy hoặc từ chối.';
        } else if (error === 'bad_oauth_callback' || error === 'invalid_request') {
          friendlyMsg = 'Yêu cầu đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.';
        } else if (errorDescription) {
          try {
            friendlyMsg = `Lỗi đăng nhập Google: ${decodeURIComponent(errorDescription.replace(/\+/g, ' '))}`;
          } catch {
            friendlyMsg = `Lỗi đăng nhập Google: ${errorDescription}`;
          }
        }
        setErrorMsg(friendlyMsg);
      }
      return false;
    }

    // 2. Process implicit flow hash tokens
    if (accessToken && refreshToken) {
      if (isExchangingCodeRef.current) return false;
      isExchangingCodeRef.current = true;
      try {
        const { data, error: sErr } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
        if (sErr) throw sErr;
        if (isMountedRef.current && data.session) {
          authHandledRef.current = true;
          let isAdmin = decodeJwtRole(data.session.access_token) === UserRole.ADMIN;
          await handleNavigateAfterAuth(isAdmin);
          return true;
        }
      } catch (err: any) {
        console.warn('[Google Auth] setSession error:', err);
        if (isMountedRef.current) {
          setErrorMsg(parseErrorMessage(err, 'Không thể thiết lập phiên đăng nhập. Vui lòng thử lại.'));
        }
      } finally {
        isExchangingCodeRef.current = false;
        if (isMountedRef.current) setGoogleLoading(false);
      }
      return false;
    }

    // 3. Process PKCE authorization code with single-use guard
    if (code) {
      if (exchangedCodesRef.current.has(code)) {
        if (__DEV__) console.log('[Google Auth] Code already exchanged, skipping duplicate:', code);
        return false;
      }
      if (isExchangingCodeRef.current) {
        if (__DEV__) console.log('[Google Auth] Exchange already in progress, skipping concurrent call');
        return false;
      }

      exchangedCodesRef.current.add(code);
      isExchangingCodeRef.current = true;

      try {
        if (__DEV__) console.log('[Google Auth] Exchanging authorization code for session...');
        const { data: sData, error: sErr } = await supabase.auth.exchangeCodeForSession(code);
        if (sErr) throw sErr;
        if (isMountedRef.current && sData.session) {
          authHandledRef.current = true;
          let isAdmin = decodeJwtRole(sData.session.access_token) === UserRole.ADMIN;
          await handleNavigateAfterAuth(isAdmin);
          return true;
        }
      } catch (err: any) {
        console.warn('[Google Auth] exchangeCodeForSession error:', err);
        if (isMountedRef.current) {
          setErrorMsg(parseErrorMessage(err, 'Không thể đăng nhập bằng Google. Vui lòng thử lại sau.'));
        }
      } finally {
        isExchangingCodeRef.current = false;
        if (isMountedRef.current) setGoogleLoading(false);
      }
      return false;
    }

    return false;
  };

  useEffect(() => {
    isMountedRef.current = true;

    const { data: { subscription: authSub } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        if (!isMountedRef.current || !session) return;
        if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
          let isAdmin = decodeJwtRole(session.access_token) === UserRole.ADMIN;
          if (!isAdmin && session.user?.id) {
            const { data: p } = await supabase.from('profiles').select('role').eq('id', session.user.id).maybeSingle();
            if (p?.role === UserRole.ADMIN) isAdmin = true;
          }
          if (isMountedRef.current) {
            await handleNavigateAfterAuth(isAdmin);
          }
        }
      }
    );

    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hash?.includes('access_token')) {
      const hash = window.location.hash.substring(1);
      const params = new URLSearchParams(hash);
      const access_token = params.get('access_token');
      const refresh_token = params.get('refresh_token');
      if (access_token && refresh_token) {
        supabase.auth.setSession({ access_token, refresh_token }).then(async ({ data, error }) => {
          if (isMountedRef.current && !error && data.session) {
            let isAdmin = decodeJwtRole(data.session.access_token) === UserRole.ADMIN;
            await handleNavigateAfterAuth(isAdmin);
          }
        });
      }
    }

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (isMountedRef.current && session) {
        let isAdmin = decodeJwtRole(session.access_token) === UserRole.ADMIN;
        if (!isAdmin && session.user?.id) {
          const { data: p } = await supabase.from('profiles').select('role').eq('id', session.user.id).maybeSingle();
          if (p?.role === UserRole.ADMIN) isAdmin = true;
        }
        if (isMountedRef.current) {
          await handleNavigateAfterAuth(isAdmin);
        }
      }
    });

    const handleDeepLink = async (event: { url: string }) => {
      if (!isMountedRef.current || !event.url) return;
      try {
        await processOAuthUrl(event.url);
      } catch (err) {
        console.warn('[DeepLink] OAuth callback error:', err);
      }
    };

    const sub = Linking.addEventListener('url', handleDeepLink);
    Linking.getInitialURL().then((url) => {
      if (isMountedRef.current && url) {
        setTimeout(() => {
          if (isMountedRef.current) handleDeepLink({ url });
        }, 50);
      }
    });

    return () => {
      isMountedRef.current = false;
      sub.remove();
      authSub.unsubscribe();
    };
  }, []);

  useEffect(() => {
    setIsSignUp(mode === 'signup');
    setCaptchaToken(null);
    turnstileRef.current?.reset();
  }, [mode]);

  const handleSubmit = async () => {
    if (!email || !password) {
      setErrorMsg('Vui lòng điền đầy đủ email và mật khẩu');
      return;
    }
    if (isSignUp && !agreed) {
      setErrorMsg('Vui lòng đọc và đồng ý với cam kết bảo mật dữ liệu');
      return;
    }
    if (isSignUp) {
      if (!turnstileSiteKey) {
        setErrorMsg('Đăng ký tạm thời bị vô hiệu hóa do thiếu cấu hình CAPTCHA.');
        return;
      }
      if (!captchaToken) {
        setErrorMsg('Vui lòng hoàn thành xác minh bảo vệ (CAPTCHA) trước khi tạo tài khoản.');
        return;
      }
    } else {
      if (turnstileSiteKey && !captchaToken) {
        setErrorMsg('Vui lòng hoàn thành xác minh bảo vệ (CAPTCHA) trước khi đăng nhập.');
        return;
      }
    }
    setLoading(true);
    setErrorMsg('');
    setInfoMsg('');

    try {
      if (isSignUp) {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: buildSupabaseSignUpOptions({
            fullName,
            captchaToken,
          }),
        });
        if (error) {
          const errCode = (error as any)?.code || (error as any)?.error_code || '';
          const errMsg = (error?.message || '').toLowerCase();
          if (errCode === 'captcha_failed' || errMsg.includes('captcha')) {
            throw new Error('Xác thực bảo vệ CAPTCHA thất bại hoặc đã hết hạn. Vui lòng xác thực lại.');
          }
          throw error;
        }

        if (data.session) {
          let isAdmin = decodeJwtRole(data.session.access_token) === UserRole.ADMIN;
          if (!isAdmin && data.user?.id) {
            const { data: p } = await supabase.from('profiles').select('role').eq('id', data.user.id).maybeSingle();
            if (p?.role === UserRole.ADMIN) isAdmin = true;
          }
          await handleNavigateAfterAuth(isAdmin);
          return;
        }

        setShowSignupOtpModal(true);
        setSignupOtpCode('');
        setSignupOtpError('');
        setSignupOtpSuccess('');
        setResendCountdown(60);
        setCanResend(false);
      } else {
        const signInOptions = buildSupabaseSignInOptions({ captchaToken });
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
          ...(signInOptions ? { options: signInOptions } : {}),
        });
        if (error) {
          const errCode = (error as any)?.code || (error as any)?.error_code || '';
          const errMsg = (error?.message || '').toLowerCase();
          if (errCode === 'captcha_failed' || errMsg.includes('captcha')) {
            throw new Error('Xác thực bảo vệ CAPTCHA thất bại hoặc đã hết hạn. Vui lòng xác thực lại.');
          }
          throw new Error('Email hoặc mật khẩu không chính xác!');
        }
        
        let isAdmin = data.session?.access_token
          ? decodeJwtRole(data.session.access_token) === UserRole.ADMIN
          : false;
        
        if (!isAdmin && data.user?.id) {
          const { data: p } = await supabase.from('profiles').select('role').eq('id', data.user.id).maybeSingle();
          if (p?.role === UserRole.ADMIN) isAdmin = true;
        }
        
        await handleNavigateAfterAuth(isAdmin);
      }
    } catch (err: any) {
      setErrorMsg(parseErrorMessage(err, 'Có lỗi xảy ra trong quá trình xử lý'));
    } finally {
      setLoading(false);
      setCaptchaToken(null);
      turnstileRef.current?.reset();
    }
  };

  const handleGoogleSignIn = async () => {
    if (isSignUp && !agreed) {
      setErrorMsg('Vui lòng đọc và đồng ý với cam kết bảo mật dữ liệu');
      return;
    }
    authHandledRef.current = false;
    setGoogleLoading(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      // Giới hạn đã biết (Explicit limitation):
      // Supabase signInWithOAuth chuyển hướng trực tiếp sang Google IdP và không hỗ trợ captchaToken client-side.
      // Cơ chế phòng chống bot cho Google OAuth do hạ tầng bảo mật của Google và Supabase OAuth đảm nhiệm.
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const origin = getSiteOrigin();
        const redirectTo = `${origin}/dang-nhap`;
        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo,
            queryParams: {
              access_type: 'offline',
              prompt: 'consent',
            },
          },
        });
        if (error) throw error;
      } else {
        // Mobile (Android / iOS / Expo Go)
        const redirectUrl = Linking.createURL('dang-nhap');
        if (__DEV__) console.log('[Google Auth] Mobile redirectUrl:', redirectUrl);
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: redirectUrl,
            skipBrowserRedirect: true,
            queryParams: {
              access_type: 'offline',
              prompt: 'consent',
            },
          },
        });

        if (error) throw error;

        if (data?.url) {
          if (__DEV__) console.log('[Google Auth] Opening auth session with url:', data.url);
          const res = await WebBrowser.openAuthSessionAsync(data.url, redirectUrl);
          if (__DEV__) console.log('[Google Auth] WebBrowser result:', res.type, res);

          if (res.type === 'success' && res.url) {
            await processOAuthUrl(res.url);
            return;
          }

          if (res.type === 'cancel' || res.type === 'dismiss') {
            // Android OS dismisses Chrome Custom Tab when intercepting the deep link intent.
            // Allow a grace period for Linking.addEventListener('url') to deliver the callback.
            if (__DEV__) console.log(`[Google Auth] Browser ${res.type}ed. Waiting grace period for deep link...`);
            await new Promise((resolve) => setTimeout(resolve, 1500));

            if (isMountedRef.current && !authHandledRef.current && !isExchangingCodeRef.current) {
              if (__DEV__) console.log('[Google Auth] Sign-in cancelled or dismissed by user');
              setGoogleLoading(false);
            }
            return;
          }
        }
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setErrorMsg(parseErrorMessage(err, 'Không thể đăng nhập bằng Google. Vui lòng thử lại sau.'));
      }
    } finally {
      if (isMountedRef.current && !isExchangingCodeRef.current && !authHandledRef.current) {
        setGoogleLoading(false);
      }
    }
  };

  const toggleMode = () => {
    setIsSignUp(!isSignUp);
    setErrorMsg('');
    setInfoMsg('');
    setCaptchaToken(null);
    turnstileRef.current?.reset();
    router.replace((isSignUp ? APP_ROUTES.SIGN_IN : APP_ROUTES.SIGN_UP) as any);
  };

  const fieldStyle = (name: string) => ({
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: focused === name ? 1.5 : 1,
    borderColor: focused === name ? BRAND_COLORS.primary : 'rgba(27,36,32,0.14)',
    fontFamily: F.regular,
    fontSize: 14,
    color: BRAND_COLORS.text,
    backgroundColor: focused === name ? '#fff' : '#FDFAF4',
  });

  const submissionCheck = isSignupSubmissionAllowed({
    isSignUp,
    siteKey: turnstileSiteKey,
    captchaToken,
    loading,
    googleLoading,
  });
  const isSubmitDisabled = !submissionCheck.allowed;

  return (
    <View style={{ flex: 1, flexDirection: isDesktop ? 'row' : 'column', backgroundColor: '#0f4c5c' }}>

      {/* ── LEFT PANEL ─────────────────────────────────────────────────── */}
      {isDesktop && (
        <View style={{ flex: 1, backgroundColor: '#0f4c5c', padding: 52, justifyContent: 'flex-start', gap: 48 }}>

          {/* Logo */}
          <Pressable
            onPress={() => router.push(APP_ROUTES.LANDING as any)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
          >
            <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center' }}>
              <Compass size={18} color={BRAND_COLORS.textDark} />
            </View>
            <Text style={{ fontFamily: F.loraBold, fontSize: 18, color: BRAND_COLORS.textDark }}>ViVu Planner</Text>
          </Pressable>

          {/* Tagline + benefits */}
          <View style={{ gap: 32 }}>
            <View style={{ gap: 16 }}>
              <View style={{ alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 100, backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.15)' }}>
                <Text style={{ fontFamily: F.semiBold, fontSize: 10, letterSpacing: 1.2, color: 'rgba(243,236,220,0.55)', textTransform: 'uppercase' }}>
                  Du lịch thông minh
                </Text>
              </View>
              <Text style={{ fontFamily: F.loraBold, fontSize: 36, lineHeight: 48, color: '#F3ECDC' }}>
                Lên kế hoạch{'\n'}
                <Text style={{ color: '#38BDF8' }}>trọn vẹn</Text>{'\n'}
                không lo nghĩ
              </Text>
              <Text style={{ fontFamily: F.regular, fontSize: 15, lineHeight: 26, color: 'rgba(243,236,220,0.55)', maxWidth: 380 }}>
                Điền 4 bước đơn giản, nhận lịch trình hoàn chỉnh — từ thời tiết thực, địa điểm thật đến xử lý sự cố tự động.
              </Text>
            </View>

            {/* Feature bullets */}
            <View style={{ gap: 14 }}>
              {[
                'Lịch trình từ Gemini AI, dữ liệu thực tế',
                'Địa điểm từ Google Places, không bịa đặt',
                'Tự động thích ứng sự cố thời tiết 24/7',
                'Hỗ trợ 11 thành phố du lịch Việt Nam',
              ].map((item, i) => (
                <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#0c77b0', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <Check size={11} color="#fff" strokeWidth={3} />
                  </View>
                  <Text style={{ fontFamily: F.regular, fontSize: 13, color: 'rgba(243,236,220,0.75)' }}>{item}</Text>
                </View>
              ))}
            </View>

            {/* City tags */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {['🏛️ Hà Nội', '🌊 Đà Nẵng', '🌆 TP. HCM', '🏮 Hội An', '🌸 Đà Lạt', '🌴 Phú Quốc'].map((c) => (
                <View key={c} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 100, backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.12)' }}>
                  <Text style={{ fontFamily: F.regular, fontSize: 12, color: 'rgba(243,236,220,0.55)' }}>{c}</Text>
                </View>
              ))}
            </View>
          </View>

          {/* Copyright */}
          <Text style={{ fontFamily: F.regular, fontSize: 11, color: 'rgba(243,236,220,0.25)', marginTop: 'auto' as any }}>
            © 2026 ViVu Planner
          </Text>
        </View>
      )}

      {/* ── FORM PANEL ─────────────────────────────────────────────────── */}
      <KeyboardAvoidingView
        style={{ width: isDesktop ? 480 : undefined, flex: isDesktop ? undefined : 1, backgroundColor: '#F8F9FA' }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: 'center',
            paddingHorizontal: isDesktop ? 48 : 24,
            paddingTop: isDesktop ? 52 : Math.max(insets.top + 24, 60),
            paddingBottom: isDesktop ? 52 : Math.max(insets.bottom + 24, 40),
          }}
          keyboardShouldPersistTaps="handled"
        >
          {/* Mobile-only logo */}
          {!isDesktop && (
            <Pressable
              onPress={() => router.push(APP_ROUTES.LANDING as any)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'center', marginBottom: 36 }}
            >
              <View style={{ width: 38, height: 38, borderRadius: 11, backgroundColor: BRAND_COLORS.primary, alignItems: 'center', justifyContent: 'center' }}>
                <Compass size={19} color="#fff" />
              </View>
              <Text style={{ fontFamily: F.loraBold, fontSize: 22, color: BRAND_COLORS.primary }}>ViVu Planner</Text>
            </Pressable>
          )}

          {/* Heading */}
          <View style={{ marginBottom: 28 }}>
            <Text style={{ fontFamily: F.loraBold, fontSize: isDesktop ? 28 : 24, lineHeight: isDesktop ? 38 : 32, color: '#1B2420', marginBottom: 8 }}>
              {isSignUp ? 'Tạo tài khoản mới' : 'Chào mừng trở lại'}
            </Text>
            <Text style={{ fontFamily: F.regular, fontSize: 14, lineHeight: 22, color: BRAND_COLORS.textSoft }}>
              {isSignUp
                ? 'Liên kết Google có cùng email sau khi đăng ký để nhận 1 lượt ViVu Pro dùng thử.'
                : 'Đăng nhập để tiếp tục với hành trình của bạn.'}
            </Text>
          </View>


          {/* Error alert */}
          {!!errorMsg && (
            <View style={{
              flexDirection: 'row', gap: 10, alignItems: 'flex-start',
              padding: 14, borderRadius: 12, marginBottom: 20,
              backgroundColor: 'rgba(178,59,59,0.07)',
              borderWidth: 1, borderColor: 'rgba(178,59,59,0.2)',
            }}>
              <AlertCircle size={16} color={BRAND_COLORS.danger} style={{ marginTop: 1 }} />
              <Text style={{ fontFamily: F.regular, fontSize: 13, color: BRAND_COLORS.danger, flex: 1, lineHeight: 20 }}>
                {typeof errorMsg === 'string' ? errorMsg : (typeof (errorMsg as any)?.message === 'string' ? (errorMsg as any).message : 'Đã có lỗi xảy ra')}
              </Text>
            </View>
          )}

          {/* Info alert */}
          {!!infoMsg && (
            <View style={{
              flexDirection: 'row', gap: 10, alignItems: 'flex-start',
              padding: 14, borderRadius: 12, marginBottom: 20,
              backgroundColor: `${BRAND_COLORS.primary}0D`,
              borderWidth: 1, borderColor: `${BRAND_COLORS.primary}25`,
            }}>
              <Sparkles size={16} color={BRAND_COLORS.primary} style={{ marginTop: 1 }} />
              <Text style={{ fontFamily: F.regular, fontSize: 13, color: BRAND_COLORS.primary, flex: 1, lineHeight: 20 }}>
                {infoMsg}
              </Text>
            </View>
          )}

          {/* Form fields */}
          <View style={{ gap: 16 }}>
            {isSignUp && (
              <View style={{ gap: 7 }}>
                <Text style={{ fontFamily: F.semiBold, fontSize: 13, color: '#1B2420' }}>Họ và tên</Text>
                <TextInput
                  style={fieldStyle('name')}
                  placeholder="Nguyễn Văn A"
                  placeholderTextColor={BRAND_COLORS.textMuted}
                  value={fullName}
                  onChangeText={setFullName}
                  onFocus={() => setFocused('name')}
                  onBlur={() => setFocused(null)}
                  autoCapitalize="words"
                />
              </View>
            )}

            <View style={{ gap: 7 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontFamily: F.semiBold, fontSize: 13, color: '#1B2420' }}>Email</Text>
              </View>
              <TextInput
                style={fieldStyle('email')}
                placeholder="you@example.com"
                placeholderTextColor={BRAND_COLORS.textMuted}
                value={email}
                onChangeText={setEmail}
                onFocus={() => setFocused('email')}
                onBlur={() => setFocused(null)}
                keyboardType="email-address"
                autoCapitalize="none"
                autoComplete="email"
              />
            </View>

            <View style={{ gap: 7 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontFamily: F.semiBold, fontSize: 13, color: '#1B2420' }}>Mật khẩu</Text>
                {!isSignUp && (
                  <Pressable
                    testID="btn-forgot-password"
                    onPress={() => {
                      setForgotEmail(email);
                      setForgotError('');
                      setForgotSuccess('');
                      setForgotStep('email');
                      setShowForgotModal(true);
                    }}
                    style={{ cursor: 'pointer' as any }}
                  >
                    <Text style={{ fontFamily: F.semiBold, fontSize: 12, color: BRAND_COLORS.primary }}>
                      Quên mật khẩu?
                    </Text>
                  </Pressable>
                )}
              </View>
              <TextInput
                style={fieldStyle('password')}
                placeholder="••••••••"
                placeholderTextColor={BRAND_COLORS.textMuted}
                value={password}
                onChangeText={setPassword}
                onFocus={() => setFocused('password')}
                onBlur={() => setFocused(null)}
                secureTextEntry
                autoComplete={isSignUp ? 'new-password' : 'current-password'}
              />
            </View>
          </View>

          {isSignUp && (
            <Pressable
              onPress={() => setAgreed(!agreed)}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 10,
                marginTop: 18,
                paddingHorizontal: 2,
              }}
            >
              <View style={{
                width: 18, height: 18, borderRadius: 4,
                borderWidth: 1.5,
                borderColor: agreed ? BRAND_COLORS.primary : 'rgba(27,36,32,0.3)',
                backgroundColor: agreed ? BRAND_COLORS.primary : 'transparent',
                alignItems: 'center', justifyContent: 'center',
                marginTop: 2,
              }}>
                {agreed && <Check size={12} color="#fff" strokeWidth={3} />}
              </View>
              <Text style={{ fontFamily: F.regular, fontSize: 12, lineHeight: 18, color: BRAND_COLORS.textSoft, flex: 1 }}>
                Tôi cam đoan thông tin cung cấp là chính xác và đồng ý cho ViVu Planner sử dụng, phân tích dữ liệu cá nhân theo{' '}
                <Text style={{ fontFamily: F.semiBold, color: BRAND_COLORS.primary, textDecorationLine: 'underline' }}>Chính sách bảo mật</Text>
                {' '}nhằm tối ưu hóa lộ trình du lịch cá nhân hóa.
              </Text>
            </Pressable>
          )}

          {/* Turnstile CAPTCHA: Luôn hiển thị cho đăng ký (Fail-Closed); nếu đã cấu hình Site Key thì kích hoạt cho cả đăng nhập */}
          {(isSignUp || Boolean(turnstileSiteKey)) && (
            <View style={{ marginTop: 16 }}>
              <Turnstile
                ref={turnstileRef}
                siteKey={turnstileSiteKey}
                action={isSignUp ? 'signup' : 'login'}
                size={Platform.OS === 'web' && width < 360 ? 'compact' : 'normal'}
                onSuccess={(token) => {
                  setCaptchaToken(token);
                  setErrorMsg('');
                }}
                onExpire={() => {
                  setCaptchaToken(null);
                }}
                onError={() => {
                  setCaptchaToken(null);
                }}
              />
            </View>
          )}

          {/* Submit */}
          <Pressable
            accessibilityRole="button"
            testID="submit-auth-btn"
            onPress={handleSubmit}
            disabled={isSubmitDisabled}
            style={({ pressed }) => ({
              opacity: isSubmitDisabled ? 0.65 : (pressed ? 0.9 : 1),
              ...(Platform.OS === 'web' ? { cursor: isSubmitDisabled ? 'not-allowed' : 'pointer' } as any : {}),
            })}
          >
            <View style={[styles.submitBtn, { backgroundColor: '#0c77b0', shadowColor: '#0c77b0' }]}>
              {loading
                ? <ActivityIndicator color="#fff" size="small" />
                : <>
                    <Text style={styles.submitBtnText}>
                      {isSignUp ? 'Tạo tài khoản' : 'Đăng nhập'}
                    </Text>
                    <ArrowRight size={16} color="#fff" />
                  </>
              }
            </View>
          </Pressable>

          {/* OR Divider */}
          <View style={{
            flexDirection: 'row', alignItems: 'center', gap: 12,
            marginTop: 20, marginBottom: 16,
          }}>
            <View style={{ flex: 1, height: 1, backgroundColor: 'rgba(27,36,32,0.12)' }} />
            <Text style={{ fontFamily: F.semiBold, fontSize: 11, color: BRAND_COLORS.textMuted, letterSpacing: 0.5, textTransform: 'uppercase' }}>
              HOẶC
            </Text>
            <View style={{ flex: 1, height: 1, backgroundColor: 'rgba(27,36,32,0.12)' }} />
          </View>

          {/* Google Sign-In / Sign-Up Button */}
          <Pressable
            accessibilityRole="button"
            testID="google-auth-btn"
            onPress={handleGoogleSignIn}
            disabled={googleLoading || loading}
            style={({ pressed }) => ({
              opacity: (googleLoading || loading) ? 0.65 : (pressed ? 0.9 : 1),
              ...(Platform.OS === 'web' ? { cursor: 'pointer' } as any : {}),
            })}
          >
            <View style={styles.googleBtn}>
              {googleLoading ? (
                <ActivityIndicator color={BRAND_COLORS.primary} size="small" />
              ) : (
                <>
                  <GoogleIcon />
                  <Text style={styles.googleBtnText}>
                    {isSignUp ? 'Đăng ký nhanh bằng Google' : 'Đăng nhập nhanh bằng Google'}
                  </Text>
                </>
              )}
            </View>
          </Pressable>

          {/* Toggle */}
          <View style={{ marginTop: 20, paddingTop: 20, borderTopWidth: 0.5, borderTopColor: 'rgba(27,36,32,0.1)', alignItems: 'center' }}>
            <Pressable onPress={toggleMode}>
              <Text style={{ fontFamily: F.regular, fontSize: 13, color: BRAND_COLORS.textSoft }}>
                {isSignUp ? 'Đã có tài khoản? ' : 'Chưa có tài khoản? '}
                <Text style={{ fontFamily: F.semiBold, color: BRAND_COLORS.primary }}>
                  {isSignUp ? 'Đăng nhập ngay' : 'Tạo tài khoản mới'}
                </Text>
              </Text>
            </Pressable>
          </View>

          {/* Back to landing — mobile */}
          {!isDesktop && (
            <View style={{ marginTop: 12, alignItems: 'center' }}>
              <Pressable onPress={() => router.push(APP_ROUTES.LANDING as any)}>
                <Text style={{ fontFamily: F.regular, fontSize: 12, color: BRAND_COLORS.textMuted }}>
                  ← Quay về trang chủ
                </Text>
              </Pressable>
            </View>
          )}

        </ScrollView>
      </KeyboardAvoidingView>

      {/* ── MODAL XÁC THỰC OTP ĐĂNG KÝ ─────────────────────────────────── */}
      {showSignupOtpModal && (
        <Modal visible={showSignupOtpModal} transparent animationType="fade" onRequestClose={handleChangeEmailInSignupModal}>
          <View
            style={(Platform.OS === 'web' ? {
              position: 'fixed' as any,
              top: 0, left: 0, right: 0, bottom: 0,
              zIndex: 9999, justifyContent: 'center', alignItems: 'center',
              backgroundColor: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(6px)',
              padding: 16,
            } : {
              flex: 1, justifyContent: 'center', alignItems: 'center',
              backgroundColor: 'rgba(0,0,0,0.65)', padding: 16,
            }) as any}
          >
            <View
              style={{
                backgroundColor: '#ffffff',
                borderRadius: 24,
                width: '100%',
                maxWidth: 480,
                maxHeight: '100%',
                overflow: 'hidden',
                borderWidth: 1,
                borderColor: '#E2E8F0',
                shadowColor: '#000',
                shadowOffset: { width: 0, height: 12 },
                shadowOpacity: 0.15,
                shadowRadius: 24,
                elevation: 12,
              }}
            >
              {/* Modal Header */}
              <View style={{ backgroundColor: '#0f4c5c', paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' }}>
                    <Mail size={20} color="#FFFFFF" />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: 17, fontWeight: '800', color: '#ffffff' }}>Xác thực tài khoản</Text>
                    <Text style={{ fontSize: 12, color: 'rgba(255,255,255,0.85)' }}>Kích hoạt tài khoản ViVu Planner</Text>
                  </View>
                </View>
                <Pressable
                  onPress={handleChangeEmailInSignupModal}
                  accessibilityRole="button"
                  accessibilityLabel="Đóng xác thực tài khoản"
                  style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' }}
                >
                  <X size={18} color="#ffffff" />
                </Pressable>
              </View>

              <ScrollView style={{ flexGrow: 0, minHeight: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 16 }}>
                {/* Thông báo lỗi / thành công */}
                {signupOtpError ? (
                  <View style={{ backgroundColor: '#FEF2F2', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#FECACA', flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <AlertCircle size={16} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#991B1B', fontWeight: '600', flex: 1 }}>{signupOtpError}</Text>
                  </View>
                ) : null}

                {signupOtpSuccess ? (
                  <View style={{ backgroundColor: '#ECFDF5', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#A7F3D0', flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <CheckCircle2 size={16} color="#059669" />
                    <Text style={{ fontSize: 12, color: '#065F46', fontWeight: '600', flex: 1 }}>{signupOtpSuccess}</Text>
                  </View>
                ) : null}

                <Text style={{ fontSize: 13, color: '#475569', lineHeight: 20 }}>
                  Mã xác thực 6 số đã được gửi đến email <Text style={{ fontWeight: '700', color: '#0F172A' }}>{email}</Text>. Vui lòng nhập mã để kích hoạt tài khoản.
                </Text>

                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 13, fontWeight: '600', color: '#334155' }}>Mã OTP (6 chữ số)</Text>
                  <TextInput
                    testID="input-signup-otp"
                    style={{
                      backgroundColor: '#ffffff', borderWidth: 1.5, borderColor: '#CBD5E1',
                      borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 22,
                      fontWeight: '800', textAlign: 'center', letterSpacing: 6, color: '#0f4c5c',
                    }}
                    placeholder="123456"
                    placeholderTextColor="#94A3B8"
                    keyboardType="number-pad"
                    maxLength={6}
                    value={signupOtpCode}
                    onChangeText={(val) => {
                      setSignupOtpCode(val);
                      if (signupOtpError) setSignupOtpError('');
                    }}
                    onSubmitEditing={handleConfirmSignupOtp}
                  />
                </View>

                <Pressable
                  testID="btn-confirm-signup-otp"
                  onPress={handleConfirmSignupOtp}
                  disabled={signupOtpLoading}
                  style={{
                    backgroundColor: '#0c77b0', paddingVertical: 13, borderRadius: 14,
                    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, marginTop: 4,
                    opacity: signupOtpLoading ? 0.7 : 1,
                  }}
                >
                  {signupOtpLoading ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <>
                      <CheckCircle2 size={18} color="#ffffff" />
                      <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 14 }}>Xác thực & Đăng nhập</Text>
                    </>
                  )}
                </Pressable>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                  <Pressable
                    onPress={handleResendSignupOtp}
                    disabled={!canResend || signupOtpLoading}
                    style={{ paddingVertical: 4 }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '600', color: canResend ? '#0c77b0' : '#94A3B8' }}>
                      {canResend ? '🔄 Gửi lại mã OTP' : `⏳ Gửi lại sau ${resendCountdown}s`}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={handleChangeEmailInSignupModal}
                    style={{ paddingVertical: 4 }}
                  >
                    <Text style={{ fontSize: 13, color: '#64748B', textDecorationLine: 'underline' }}>
                      Đổi email
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}

      {/* ── MODAL QUÊN MẬT KHẨU ────────────────────────────────────────── */}
      {showForgotModal && (
        <Modal visible={showForgotModal} transparent animationType="fade" onRequestClose={() => setShowForgotModal(false)}>
          <View
            style={(Platform.OS === 'web' ? {
              position: 'fixed' as any,
              top: 0, left: 0, right: 0, bottom: 0,
              zIndex: 9999, justifyContent: 'center', alignItems: 'center',
              backgroundColor: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(6px)',
              padding: 16,
            } : {
              flex: 1, justifyContent: 'center', alignItems: 'center',
              backgroundColor: 'rgba(0,0,0,0.65)', padding: 16,
            }) as any}
          >
            <View
              style={{
                backgroundColor: '#ffffff',
                borderRadius: 24,
                width: '100%',
                maxWidth: 480,
                maxHeight: '100%',
                overflow: 'hidden',
                borderWidth: 1,
                borderColor: '#E2E8F0',
                shadowColor: '#000',
                shadowOffset: { width: 0, height: 12 },
                shadowOpacity: 0.15,
                shadowRadius: 24,
                elevation: 12,
              }}
            >
              {/* Modal Header */}
              <View style={{ backgroundColor: '#1B3A2D', paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(110,231,183,0.2)', alignItems: 'center', justifyContent: 'center' }}>
                    <KeyRound size={20} color="#6EE7B7" />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: 17, fontWeight: '800', color: '#ffffff' }}>Quên Mật Khẩu</Text>
                    <Text style={{ fontSize: 12, color: '#A7F3D0' }}>Khôi phục quyền truy cập tài khoản</Text>
                  </View>
                </View>
                <Pressable
                  onPress={() => setShowForgotModal(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Đóng quên mật khẩu"
                  style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' }}
                >
                  <X size={18} color="#ffffff" />
                </Pressable>
              </View>

              <ScrollView style={{ flexGrow: 0, minHeight: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 16 }}>
                {/* Thông báo lỗi / thành công */}
                {forgotError ? (
                  <View style={{ backgroundColor: '#FEF2F2', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#FECACA', flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <AlertCircle size={16} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#991B1B', fontWeight: '600', flex: 1 }}>{typeof forgotError === 'string' ? forgotError : (typeof (forgotError as any)?.message === 'string' ? (forgotError as any).message : 'Đã có lỗi xảy ra')}</Text>
                  </View>
                ) : null}

                {forgotSuccess ? (
                  <View style={{ backgroundColor: '#ECFDF5', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#A7F3D0', flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <CheckCircle2 size={16} color="#059669" />
                    <Text style={{ fontSize: 12, color: '#065F46', fontWeight: '600', flex: 1 }}>{forgotSuccess}</Text>
                  </View>
                ) : null}

                {/* BƯỚC 1: NHẬP EMAIL */}
                {forgotStep === 'email' && (
                  <View style={{ gap: 14 }}>
                    <Text style={{ fontSize: 13, color: '#475569', lineHeight: 20 }}>
                      Nhập địa chỉ email tài khoản của bạn. Chúng tôi sẽ gửi mã xác nhận OTP 6 số về hòm thư Gmail để bạn đặt lại mật khẩu.
                    </Text>
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 13, fontWeight: '600', color: '#334155' }}>Email tài khoản</Text>
                      <TextInput
                        style={{
                          backgroundColor: '#ffffff', borderWidth: 1.5, borderColor: '#CBD5E1',
                          borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14, color: '#0F172A',
                        }}
                        placeholder="email@example.com"
                        keyboardType="email-address"
                        autoCapitalize="none"
                        value={forgotEmail}
                        onChangeText={setForgotEmail}
                      />
                    </View>
                    <Pressable
                      onPress={handleSendOtp}
                      disabled={forgotLoading}
                      style={{
                        backgroundColor: '#0c77b0', paddingVertical: 12, borderRadius: 12,
                        alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, marginTop: 6,
                      }}
                    >
                      {forgotLoading ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <>
                          <Mail size={16} color="#ffffff" />
                          <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 14 }}>Gửi mã xác nhận OTP</Text>
                        </>
                      )}
                    </Pressable>
                  </View>
                )}

                {/* BƯỚC 2: NHẬP MÃ OTP */}
                {forgotStep === 'otp' && (
                  <View style={{ gap: 14 }}>
                    <Text style={{ fontSize: 13, color: '#475569', lineHeight: 20 }}>
                      Mã xác nhận gồm 6 chữ số đã được gửi đến <Text style={{ fontWeight: '700', color: '#0F172A' }}>{forgotEmail}</Text>. Mã có hiệu lực trong 10 phút.
                    </Text>
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 13, fontWeight: '600', color: '#334155' }}>Mã OTP (6 chữ số)</Text>
                      <TextInput
                        style={{
                          backgroundColor: '#ffffff', borderWidth: 1.5, borderColor: '#CBD5E1',
                          borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 20,
                          fontWeight: '800', textAlign: 'center', letterSpacing: 6, color: BRAND_COLORS.primary,
                        }}
                        placeholder="123456"
                        keyboardType="number-pad"
                        maxLength={6}
                        value={forgotOtp}
                        onChangeText={setForgotOtp}
                      />
                    </View>
                    <Pressable
                      onPress={handleVerifyOtp}
                      disabled={forgotLoading}
                      style={{
                        backgroundColor: '#0c77b0', paddingVertical: 12, borderRadius: 12,
                        alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, marginTop: 6,
                      }}
                    >
                      {forgotLoading ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 14 }}>Xác thực mã OTP</Text>
                      )}
                    </Pressable>
                    <Pressable onPress={() => setForgotStep('email')} style={{ alignItems: 'center', paddingVertical: 4 }}>
                      <Text style={{ fontSize: 12, color: '#64748B', textDecorationLine: 'underline' }}>
                        Gửi lại mã hoặc đổi email
                      </Text>
                    </Pressable>
                  </View>
                )}

                {/* BƯỚC 3: ĐẶT MẬT KHẨU MỚI */}
                {forgotStep === 'newPassword' && (
                  <View style={{ gap: 14 }}>
                    <Text style={{ fontSize: 13, color: '#475569', lineHeight: 20 }}>
                      Mã xác thực thành công. Vui lòng nhập mật khẩu mới cho tài khoản của bạn.
                    </Text>
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 13, fontWeight: '600', color: '#334155' }}>Mật khẩu mới</Text>
                      <TextInput
                        style={{
                          backgroundColor: '#ffffff', borderWidth: 1.5, borderColor: '#CBD5E1',
                          borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14, color: '#0F172A',
                        }}
                        placeholder="Tối thiểu 6 ký tự..."
                        secureTextEntry
                        value={forgotNewPassword}
                        onChangeText={setForgotNewPassword}
                      />
                    </View>
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 13, fontWeight: '600', color: '#334155' }}>Xác nhận mật khẩu mới</Text>
                      <TextInput
                        style={{
                          backgroundColor: '#ffffff', borderWidth: 1.5, borderColor: '#CBD5E1',
                          borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14, color: '#0F172A',
                        }}
                        placeholder="Nhập lại mật khẩu mới..."
                        secureTextEntry
                        value={forgotConfirmPassword}
                        onChangeText={setForgotConfirmPassword}
                      />
                    </View>
                    <Pressable
                      onPress={handleResetPassword}
                      disabled={forgotLoading}
                      style={{
                        backgroundColor: '#0c77b0', paddingVertical: 12, borderRadius: 12,
                        alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, marginTop: 6,
                      }}
                    >
                      {forgotLoading ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <>
                          <KeyRound size={16} color="#ffffff" />
                          <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 14 }}>Hoàn tất đổi mật khẩu</Text>
                        </>
                      )}
                    </Pressable>
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}

    </View>
  );
}
