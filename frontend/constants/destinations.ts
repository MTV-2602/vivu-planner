import type { ImageSourcePropType } from 'react-native';
import { supabase } from '../lib/supabase';

type DestinationPlace = { name: string; image?: ImageSourcePropType };

const destinationImageSource = (objectPath: string): ImageSourcePropType => ({
  uri: supabase.storage.from('destination-images').getPublicUrl(objectPath).data.publicUrl,
});

export const DESTINATION_PLACES: DestinationPlace[] = [
  { name: 'An Giang - Phú Quốc', image: destinationImageSource('destinations/an-giang-phu-quoc.jpg') },
  { name: 'Bình Định - Quy Nhơn', image: destinationImageSource('destinations/binh-dinh-cu-quy-nhon.jpg') },
  { name: 'Bình Thuận - Mũi Né/ Phan Thiết', image: destinationImageSource('destinations/binh-thuan-mui-ne-phan-thiet.jpg') },
  { name: 'Bình Thuận - Phan Thiết, Phú Quý', image: destinationImageSource('destinations/binh-thuan-phan-thiet-phu-quy.jpg') },
  { name: 'Đà Nẵng - Hội An', image: destinationImageSource('destinations/da-nang-hoi-an.jpg') },
  { name: 'Đắk Lắk', image: destinationImageSource('destinations/dak-lak.jpg') },
  { name: 'Hà Nội', image: destinationImageSource('destinations/ha-noi.jpg') },
  { name: 'Hồ Chí Minh', image: destinationImageSource('destinations/ho-chi-minh.webp') },
  { name: 'Huế', image: destinationImageSource('destinations/hue.jpg') },
  { name: 'Khánh Hòa - Nha Trang, Bình Hưng', image: destinationImageSource('destinations/khanh-hoa-nha-trang-binh-hung.jpg') },
  { name: 'Lâm Đồng - Đà Lạt', image: destinationImageSource('destinations/lam-dong-da-lat.jpg') },
  { name: 'Lào Cai - Sa Pa', image: destinationImageSource('destinations/lao-cai-sa-pa.jpg') },
  { name: 'Ninh Bình', image: destinationImageSource('destinations/ninh-binh.avif') },
  { name: 'Ninh Thuận - Vĩnh Hy', image: destinationImageSource('destinations/ninh-thuan-vinh-hy.jpg') },
  { name: 'Phú Yên', image: destinationImageSource('destinations/phu-yen-cu.jpg') },
  { name: 'Quảng Ngãi - Lý Son', image: destinationImageSource('destinations/quang-ngai-ly-son.jpg') },
  { name: 'Sơn La - Mộc Châu', image: destinationImageSource('destinations/son-la-moc-chau.jpg') },
  { name: 'Tuyên Quang - Hà Giang', image: destinationImageSource('destinations/tuyen-quang-ha-giang-cu.jpg') },
  { name: 'Vũng Tàu', image: destinationImageSource('destinations/vung-tau-cu.jpg') },
];