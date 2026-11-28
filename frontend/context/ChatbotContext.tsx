import React, { createContext, useState, useContext, useCallback } from 'react';
import { usePathname } from 'expo-router';

interface ChatbotContextType {
  tripId: string | null;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  openChatbot: () => void;
  closeChatbot: () => void;
}

export const ChatbotContext = createContext<ChatbotContextType>({
  tripId: null,
  isOpen: false,
  setIsOpen: () => {},
  openChatbot: () => {},
  closeChatbot: () => {},
});

export const ChatbotProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isOpen, setIsOpen] = useState(false);
  const pathname = usePathname();
  const tripId = pathname.match(/^\/chuyen-di\/([0-9a-f-]{36})\/?$/i)?.[1] ?? null;

  const openChatbot = useCallback(() => {
    setIsOpen(true);
  }, []);

  const closeChatbot = useCallback(() => {
    setIsOpen(false);
  }, []);

  return (
    <ChatbotContext.Provider value={{
      tripId,
      isOpen,
      setIsOpen,
      openChatbot,
      closeChatbot,
    }}>
      {children}
    </ChatbotContext.Provider>
  );
};

export const useChatbot = () => useContext(ChatbotContext);
