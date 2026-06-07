async function requestJson(url, options = {}) {
  const res = await fetch(url, {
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
