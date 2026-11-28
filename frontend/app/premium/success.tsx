import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { api } from '../../lib/api';
import BrandSplash from '../../components/loading/BrandSplash';

export default function PremiumSuccessRedirect() {
  const router = useRouter();

  useEffect(() => {
    async function processRedirect() {
      let activated = false;
      try {
        const search = (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.search) ? window.location.search : '';
        if (search) {
          const { data } = await api.get(`/payment/verify-return${search}`);
          activated = data?.success === true;
        }
      } catch (e) {
        console.error('Redirect verify error:', e);
      } finally {
        router.replace(activated ? '/chuyen-di?paid=1' : '/chuyen-di?paid=0');
      }
    }
    processRedirect();
  }, []);

  return <BrandSplash message="Đang xác thực thanh toán và kích hoạt lượt AI" />;
}
