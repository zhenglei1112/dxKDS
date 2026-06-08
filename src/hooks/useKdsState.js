import { useCallback, useEffect, useRef, useState } from 'react';
import { getApiUrl } from '../services/orderApi';

const emptyState = {
  orders: [],
  menu: [],
  kitchen_stations: [],
  config: null,
  serverTime: null
};

export function useKdsState() {
  const [state, setState] = useState(emptyState);
  const [connection, setConnection] = useState('connecting');
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const retryRef = useRef(null);

  const applyPayload = useCallback((payload) => {
    if (!payload) return;

    setState({
      orders: payload.orders || [],
      menu: payload.menu || [],
      kitchen_stations: payload.kitchen_stations || [],
      config: payload.config || null,
      serverTime: payload.serverTime || null
    });

    if (payload.serverTime) {
      const parsed = Date.parse(payload.serverTime);
      if (!Number.isNaN(parsed)) {
        setServerOffsetMs(parsed - Date.now());
      }
    }
  }, []);

  const refreshState = useCallback(async () => {
    const res = await fetch(getApiUrl('/api/state'));
    if (!res.ok) throw new Error('状态同步失败');
    const payload = await res.json();
    applyPayload(payload);
    return payload;
  }, [applyPayload]);

  useEffect(() => {
    let closed = false;
    let eventSource;

    async function connect() {
      setConnection('connecting');
      try {
        await refreshState();
      } catch {
        if (!closed) setConnection('offline');
      }

      if (closed) return;
      eventSource = new EventSource(getApiUrl('/api/events'));

      eventSource.onopen = () => {
        setConnection('online');
        refreshState().catch(() => setConnection('offline'));
      };

      eventSource.onmessage = (event) => {
        try {
          applyPayload(JSON.parse(event.data));
          setConnection('online');
        } catch {
          setConnection('offline');
        }
      };

      eventSource.onerror = () => {
        if (closed) return;
        setConnection('offline');
        eventSource.close();
        retryRef.current = setTimeout(connect, 3000);
      };
    }

    connect();

    return () => {
      closed = true;
      if (retryRef.current) clearTimeout(retryRef.current);
      if (eventSource) eventSource.close();
    };
  }, [applyPayload, refreshState]);

  return {
    ...state,
    connection,
    isOnline: connection === 'online',
    serverOffsetMs,
    refreshState
  };
}
