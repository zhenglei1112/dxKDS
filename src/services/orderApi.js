export function getBasePath() {
  const pathname = window.location.pathname;
  let basePath = '';
  const mIndex = pathname.indexOf('/m/');
  if (mIndex !== -1) {
    basePath = pathname.substring(0, mIndex);
  } else {
    const parts = pathname.split('/');
    if (parts.length > 1 && parts[1] && parts[1] !== 'index.html' && parts[1] !== 'assets' && parts[1] !== 'm') {
      basePath = '/' + parts[1];
    }
  }
  if (basePath.endsWith('/')) {
    basePath = basePath.slice(0, -1);
  }
  return basePath;
}

export function getApiUrl(url) {
  const basePath = getBasePath();
  return basePath + url;
}

async function requestJson(url, options = {}) {
  const res = await fetch(getApiUrl(url), {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });

  if (!res.ok) {
    let message = '操作失败';
    try {
      const data = await res.json();
      message = data.error || message;
    } catch {
      // Keep the generic message when the response is not JSON.
    }
    throw new Error(message);
  }

  return res.json();
}

export function createOrder(payload) {
  return requestJson('/api/orders', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export function updateOrderStatus(orderId, status) {
  return requestJson(`/api/orders/${orderId}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status })
  });
}

export function updateItemStatus(orderId, itemId, status, reason = '') {
  return requestJson(`/api/orders/${orderId}/items/${itemId}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status, reason })
  });
}

export function updateRush(orderId, priority) {
  return requestJson(`/api/orders/${orderId}/rush`, {
    method: 'PUT',
    body: JSON.stringify({ priority })
  });
}
