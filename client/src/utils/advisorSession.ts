import type { AdvisorChatMessage } from '@shared/types/api';

const ADVISOR_HISTORY_STORAGE_KEY = 'meridian:advisor-chat-history';
const ADVISOR_HISTORY_EVENT = 'meridian:advisor-history-updated';
const MAX_STORED_MESSAGES = 16;

export function loadAdvisorHistory(): AdvisorChatMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(ADVISOR_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is AdvisorChatMessage =>
        Boolean(m) &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0,
    );
  } catch {
    return [];
  }
}

function dispatchHistoryUpdate(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(ADVISOR_HISTORY_EVENT));
  } catch {
    // Ignore event dispatch errors
  }
}

export function saveAdvisorHistory(messages: AdvisorChatMessage[]): AdvisorChatMessage[] {
  const trimmed = messages.slice(-MAX_STORED_MESSAGES);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(ADVISOR_HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore storage quota errors
    }
    dispatchHistoryUpdate();
  }
  return trimmed;
}

export function appendAdvisorTurn(question: string, answer: string): AdvisorChatMessage[] {
  const current = loadAdvisorHistory();
  return saveAdvisorHistory([
    ...current,
    { role: 'user', content: question.trim() },
    { role: 'assistant', content: answer.trim() },
  ]);
}

export function clearAdvisorHistory(): void {
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(ADVISOR_HISTORY_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    dispatchHistoryUpdate();
  }
}

export function subscribeAdvisorHistory(onChange: (messages: AdvisorChatMessage[]) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => {
    onChange(loadAdvisorHistory());
  };
  window.addEventListener(ADVISOR_HISTORY_EVENT, handler);
  return () => window.removeEventListener(ADVISOR_HISTORY_EVENT, handler);
}
