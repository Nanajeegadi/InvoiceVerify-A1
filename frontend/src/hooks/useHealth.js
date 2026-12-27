import { useCallback, useEffect, useState } from 'react';
import { checkHealth } from '../services/api';

/**
 * Checks GET /api/health to display live backend SQLite & Gemini AI readiness.
 */
export function useHealth(pollIntervalMs = 30000) {
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await checkHealth();
      setHealth(data);
      setOnline(data?.status === 'ok');
    } catch {
      setHealth(null);
      setOnline(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    if (pollIntervalMs > 0) {
      const id = setInterval(refresh, pollIntervalMs);
      return () => clearInterval(id);
    }
    return undefined;
  }, [refresh, pollIntervalMs]);

  return { health, online, loading, refresh };
}
