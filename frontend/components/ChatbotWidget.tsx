import { useState, useEffect, useRef, useContext } from 'react';
import {
  View, Text, ScrollView, Pressable, TextInput,
  ActivityIndicator, Linking, Platform, useWindowDimensions
} from 'react-native';
import { MessageSquare, Send, Sparkles, X, Bot, User } from 'lucide-react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { usePathname } from 'expo-router';
import { useChatbot } from '../context/ChatbotContext';
import { api } from '../lib/api';
import { BRAND_COLORS } from '../constants';

interface ChatMessage {
  role: 'user' | 'model';
  content: string;
}

const SOURCES_SEPARATOR = '\n\nNguồn tham khảo:\n';

export function ChatbotWidget() {
  const { tripId, isOpen, setIsOpen } = useChatbot();
  const currentTripId = useRef(tripId);
  currentTripId.current = tripId;
  const { width: w, height: h } = useWindowDimensions();
  const compact = w < 768;
  const isTripCreation = usePathname() === '/chuyen-di/moi';
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  
  const scrollViewRef = useRef<ScrollView>(null);

  const setDefaultWelcomeMessage = () => setMessages([{
    role: 'model',
    content: tripId
      ? 'Hỏi tôi về lịch trình, ngân sách, thực đơn hoặc giá tham khảo ở các điểm trong chuyến đi.'
      : 'Tôi có thể tư vấn hành trình, gợi ý điểm ăn chơi hoặc giải đáp thắc mắc về du lịch Việt Nam.',
  }]);

  const loadChatHistory = async () => {
    try {
      const endpoint = tripId ? `/trips/${tripId}/chat?t=${Date.now()}` : `/trips/chat?t=${Date.now()}`;
      const response = await api.get(endpoint);
      if (currentTripId.current !== tripId) return;
      if (response.data?.success && response.data?.messages) {
        const loadedMessages = response.data.messages.map((m: any) => ({
          role: m.role,
          content: m.content
        }));
        
        if (loadedMessages.length > 0) {
          setMessages(loadedMessages);
          return;
        }
      }
      setDefaultWelcomeMessage();
    } catch (err) {
      console.warn('[ChatbotWidget] Failed to load chat history:', err);
      if (currentTripId.current === tripId) setDefaultWelcomeMessage();
    }
  };

  // Reset messages khi tripId thay đổi, đồng thời reset trạng thái loading và load lại lịch sử nếu đang mở widget
  useEffect(() => {
    setDefaultWelcomeMessage();
    setIsLoading(false);
    if (isOpen) {
      loadChatHistory();
    }
  }, [tripId]);

  // Load history when chatbot is opened and it hasn't loaded yet
  useEffect(() => {
    if (isOpen && messages.length <= 1) {
      loadChatHistory();
    }
  }, [isOpen]);

  // Scroll to bottom whenever messages list updates
  useEffect(() => {
    if (scrollViewRef.current) {
      setTimeout(() => {
        scrollViewRef.current?.scrollToEnd({ animated: true });
      }, 100);
    }
  }, [messages, isOpen]);

  const handleSend = async () => {
    if (!inputText.trim() || isLoading) return;

    const userMessage = inputText.trim();
    setInputText('');
    
    // Add user message to state
    const newMessages = [...messages, { role: 'user', content: userMessage } as ChatMessage];
    setMessages(newMessages);
    setIsLoading(true);

    try {
      // Map messages history to format requested by backend
      // Backend expects: history: Array<{ role: 'user' | 'model', content: string }>
      // Excluding the last user message which is sent in the body.
      // Skip the first static welcome message (role: 'model') to ensure history starts with a user message.
      const history = (messages[0]?.role === 'model' ? messages.slice(1) : messages)
        .map(m => ({
          role: m.role,
          content: m.content
        }));

      const endpoint = tripId ? `/trips/${tripId}/chat` : '/trips/chat';
      const response = await api.post(endpoint, {
        message: userMessage,
        history,
      }, { timeout: 35000 });

      if (currentTripId.current !== tripId) return;
      if (!response.data?.success) throw new Error('Response unsuccessful');
      setMessages(prev => [...prev, { role: 'model', content: response.data.responseText }]);
    } catch (error: any) {
      if (currentTripId.current !== tripId) return;
      console.error('[Chatbot] Error sending message:', error);
      const errorMsg = error.response?.data?.error || error.response?.data?.details || error.message || 'Lỗi không xác định';
      setMessages(prev => [
        ...prev,
        {
          role: 'model',
          content: `Xin lỗi, tôi đã gặp lỗi khi xử lý tin nhắn của bạn. Chi tiết: ${errorMsg}`
        }
      ]);
    } finally {
      if (currentTripId.current === tripId) setIsLoading(false);
    }
  };

  if (!isOpen) {
    return (
      <Pressable
        testID="chatbot-floating-btn"
        accessibilityRole="button"
        accessibilityLabel="Mở trợ lý ViVu"
        onPress={() => setIsOpen(true)}
        className="bg-brand-accent items-center justify-center shadow-lg"
        style={{
          width: compact ? 48 : 56,
          height: compact ? 48 : 56,
          borderRadius: 28,
          position: 'absolute',
          bottom: (compact && isTripCreation ? 124 : compact ? 16 : 24) + insets.bottom,
          right: compact ? 14 : 24,
          zIndex: 1000,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: 0.3,
          shadowRadius: 6,
          elevation: 8
        }}
      >
        <MessageSquare size={24} color="white" />
      </Pressable>
    );
  }

  // Kích thước panel thích ứng màn hình: giới hạn chiều rộng và chiều cao theo safe area
  const panelWidth = w < 420 ? Math.min(360, w - 32) : 360;
  const panelRight = w < 420 ? 16 : 24;
  const panelMaxHeight = Math.min(500, h - insets.top - insets.bottom - 96);

  return (
    <View
      className="bg-brand-bgDark border border-brand-line/50 flex-col shadow-2xl"
      style={{
        width: Platform.OS === 'web' ? panelWidth : w * 0.9,
        height: panelMaxHeight,
        borderRadius: 24,
        position: 'absolute',
        bottom: 24 + insets.bottom,
        right: Platform.OS === 'web' ? panelRight : w * 0.05,
        zIndex: 1000,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.4,
        shadowRadius: 12,
        elevation: 10,
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <View
        className="bg-brand-primaryStrong flex-row justify-between items-center px-4 py-3.5"
        style={{ borderBottomWidth: 1, borderBottomColor: 'rgba(27,36,32,0.2)' }}
      >
        <View className="flex-row items-center gap-2.5">
          <View className="bg-brand-primary p-1.5 rounded-full">
            <Sparkles size={16} color="white" />
          </View>
          <View>
            <Text className="text-white font-display font-extrabold text-sm">Trợ lý ảo ViVu AI</Text>
            <Text className="text-white/70 text-[10px] font-semibold">
              {tripId ? 'Tư vấn theo chuyến đi' : 'Tư vấn du lịch Việt Nam'}
            </Text>
          </View>
        </View>
        <Pressable
          testID="chatbot-close-btn"
          onPress={() => setIsOpen(false)}
          className="p-1 rounded-full bg-white/10 hover:bg-white/20"
        >
          <X size={16} color="white" />
        </Pressable>
      </View>

          {/* Active Trip Banner Indicator */}
          {tripId && (
            <View 
              className="bg-brand-primaryStrong flex-row items-center justify-center py-2 px-3 gap-1.5"
            >
              <Sparkles size={11} color="#FFF2E0" />
              <Text className="text-[10px] text-white font-bold" style={{ color: '#FFF2E0' }}>
                Hỏi về lịch trình, chi tiêu, món ăn và giá tham khảo
              </Text>
            </View>
          )}

          {/* Message List */}
          <ScrollView
            ref={scrollViewRef}
            className="flex-1 p-4"
            contentContainerStyle={{ gap: 16, paddingBottom: 16 }}
          >
            {messages.map((msg, index) => {
              const isModel = msg.role === 'model';
              const [content, sourceText] = isModel ? msg.content.split(SOURCES_SEPARATOR, 2) : [msg.content];
              const sources = sourceText?.split('\n').filter(url => /^https:\/\/\S+$/.test(url)) ?? [];
              return (
                <View
                  key={index}
                  className={`max-w-[85%] flex-row gap-2 ${isModel ? 'self-start' : 'self-end'}`}
                >
                  {isModel && (
                    <View className="w-6 h-6 rounded-full bg-brand-primary/20 items-center justify-center self-end mb-1">
                      <Bot size={12} color={BRAND_COLORS.primary} />
                    </View>
                  )}
                  <View
                    className={`p-3 rounded-2xl ${
                      isModel
                        ? 'bg-brand-bgAlt rounded-bl-none'
                        : 'bg-brand-primary rounded-br-none'
                    }`}
                    style={{ flexShrink: 1 }}
                  >
                    <Text
                      className="font-sans"
                      style={isModel ? { color: '#090F0C', fontSize: 14, lineHeight: 20 } : { color: '#ffffff', fontSize: 14, lineHeight: 20 }}
                    >
                      {sources.length ? content : msg.content}
                    </Text>
                    {sources.length > 0 && (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                        {sources.map((url, sourceIndex) => (
                          <Text key={url} accessibilityRole="link" onPress={() => Linking.openURL(url).catch(() => {})}
                            style={{ color: BRAND_COLORS.primary, textDecorationLine: 'underline', fontSize: 12 }}>
                            Nguồn {sourceIndex + 1}
                          </Text>
                        ))}
                      </View>
                    )}
                  </View>
                  {!isModel && (
                    <View className="w-6 h-6 rounded-full bg-brand-accent/20 items-center justify-center self-end mb-1">
                      <User size={12} color={BRAND_COLORS.accent} />
                    </View>
                  )}
                </View>
              );
            })}

            {isLoading && (
              <View className="self-start flex-row gap-2 items-center">
                <View className="w-6 h-6 rounded-full bg-brand-primary/20 items-center justify-center">
                  <Bot size={12} color={BRAND_COLORS.primary} />
                </View>
                <View className="p-3 rounded-2xl bg-brand-bgAlt rounded-bl-none flex-row gap-1.5 items-center" style={{ flexShrink: 1 }}>
                  <ActivityIndicator size="small" color={BRAND_COLORS.primary} />
                  <Text className="text-[10px] text-brand-textMuted font-serif italic">ViVu AI đang xử lý...</Text>
                </View>
              </View>
            )}
          </ScrollView>

          {/* Input area */}
          <View
            className="flex-row items-center p-3 gap-2 bg-brand-primaryStrong"
            style={{ borderTopWidth: 1, borderTopColor: 'rgba(27,36,32,0.12)' }}
          >
            <TextInput
              testID="chatbot-input"
              value={inputText}
              onChangeText={setInputText}
              onSubmitEditing={handleSend}
              placeholder="Nhập tin nhắn..."
              placeholderTextColor="#6E7B70"
              className="flex-1 px-4 py-2.5 rounded-full border border-brand-line/30 text-white text-sm"
              style={{
                backgroundColor: '#062027',
                borderColor: 'rgba(27,36,32,0.3)',
                height: 38,
                paddingVertical: 0,
                fontSize: 13.5
              }}
            />
            <Pressable
              testID="chatbot-send-btn"
              onPress={handleSend}
              disabled={!inputText.trim() || isLoading}
              className="w-9 h-9 bg-brand-accent rounded-full items-center justify-center"
              style={(!inputText.trim() || isLoading) ? { opacity: 0.5 } : undefined}
            >
              <Send size={16} color="white" />
            </Pressable>
          </View>
    </View>
  );
}
