import { useEffect, useState } from 'react';
import { LobbyPage } from './pages/LobbyPage.js';
import { RoomPage } from './pages/RoomPage.js';

const NICKNAME_KEY = 'muse-sync-nickname';

function parseRoomCodeFromPath(): string | null {
  const match = window.location.pathname.match(/^\/room\/([A-Za-z0-9_-]{3,16})\/?$/);
  return match ? match[1].toUpperCase() : null;
}

export function App() {
  const [nickname, setNickname] = useState<string>(() => {
    try {
      return localStorage.getItem(NICKNAME_KEY) || `光之吟遊詩人${Math.floor(100 + Math.random() * 900)}`;
    } catch {
      return '光之吟遊詩人';
    }
  });

  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(() => parseRoomCodeFromPath());
  const [roomPassword, setRoomPassword] = useState<string | undefined>(undefined);

  useEffect(() => {
    try {
      localStorage.setItem(NICKNAME_KEY, nickname);
    } catch {
      // ignore
    }
  }, [nickname]);

  useEffect(() => {
    const onPopState = () => {
      setActiveRoomCode(parseRoomCodeFromPath());
      setRoomPassword(undefined);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const enterRoom = (code: string, password?: string) => {
    const normalized = code.trim().toUpperCase();
    setRoomPassword(password);
    setActiveRoomCode(normalized);
    window.history.pushState({}, '', `/room/${normalized}`);
  };

  const leaveRoom = () => {
    setActiveRoomCode(null);
    setRoomPassword(undefined);
    window.history.pushState({}, '', '/');
  };

  if (activeRoomCode) {
    return (
      <RoomPage
        key={activeRoomCode}
        roomCode={activeRoomCode}
        nickname={nickname.trim() || '光之吟遊詩人'}
        initialPassword={roomPassword}
        onLeave={leaveRoom}
        onEnterRoom={enterRoom}
      />
    );
  }

  return (
    <LobbyPage
      nickname={nickname}
      onChangeNickname={setNickname}
      onEnterRoom={enterRoom}
    />
  );
}
