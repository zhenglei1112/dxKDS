import React, { useState, useEffect, useRef } from 'react';
import { getApiUrl } from './services/orderApi';

const ADMIN_PASSWORD = '8888';

const statusText = {
  pending: '待制作',
  cooking: '制作中',
  part_finished: '部分完成',
  ready: '可出餐',
  served: '已上菜',
  cancelled: '已取消',
  abnormal: '异常',
  finished: '可传菜'
};

// ==========================================
// 辅助工具函数
// ==========================================
function formatTimeElapsed(createdAt, now) {
  const diffMs = now - new Date(createdAt).getTime();
  if (diffMs < 0) return "0分0秒";
  const diffSec = Math.floor(diffMs / 1000);
  const min = Math.floor(diffSec / 60);
  const sec = diffSec % 60;
  return `${min}分${sec}秒`;
}

// 已等待时间颜色分级：<15分绿、15-30分黄、30-45分橙、≥45分红
function getElapsedColorClass(createdAt, now) {
  const diffMin = (now - new Date(createdAt).getTime()) / 60000;
  if (diffMin >= 45) return 'elapsed-red';
  if (diffMin >= 30) return 'elapsed-orange';
  if (diffMin >= 15) return 'elapsed-yellow';
  return 'elapsed-green';
}

function formatTimeRemaining(estimatedFinishAt, now) {
  const diffMs = new Date(estimatedFinishAt).getTime() - now;
  if (diffMs <= 0) {
    const overMs = now - new Date(estimatedFinishAt).getTime();
    const overSec = Math.floor(overMs / 1000);
    const min = Math.floor(overSec / 60);
    const sec = overSec % 60;
    return { text: `已超时 ${min}分${sec}秒`, isOver: true };
  }
  const diffSec = Math.floor(diffMs / 1000);
  const min = Math.floor(diffSec / 60);
  const sec = diffSec % 60;
  return { text: `${min}分${sec}秒`, isOver: false };
}

function formatEtaDisplay(order, now) {
  if (order.status === 'ready') {
    return { label: '制作完成', text: '待传菜', isOver: false };
  }
  if (!order.estimated_finish_at) {
    return { label: order.status === 'pending' ? '预计完成' : '剩余预计', text: '--', isOver: false };
  }

  if (order.status === 'pending') {
    const estTime = new Date(order.estimated_finish_at);
    const diffMs = estTime.getTime() - now;
    if (diffMs <= 0) {
      const overSec = Math.floor(Math.abs(diffMs) / 1000);
      const min = Math.floor(overSec / 60);
      const sec = overSec % 60;
      return { label: '预计完成', text: `超预计 ${min}分${sec}秒`, isOver: true };
    }
    return {
      label: '预计完成',
      text: estTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      isOver: false
    };
  }

  const data = formatTimeRemaining(order.estimated_finish_at, now);
  return {
    label: data.isOver ? '超时' : '剩余预计',
    text: data.text,
    isOver: data.isOver
  };
}

function formatDateTime(value) {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  return date.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function formatDuration(from, to) {
  if (!from || !to) return '--';
  const fromTime = new Date(from).getTime();
  const toTime = new Date(to).getTime();
  if (Number.isNaN(fromTime) || Number.isNaN(toTime) || toTime < fromTime) return '--';
  const totalSeconds = Math.floor((toTime - fromTime) / 1000);
  const min = Math.floor(totalSeconds / 60);
  const sec = totalSeconds % 60;
  return `${min}分${sec}秒`;
}

function getOrderFinishedAt(order) {
  if (order.actual_finish_at) return order.actual_finish_at;
  const itemTimes = (order.items || [])
    .map(item => item.finished_at)
    .filter(Boolean)
    .map(time => new Date(time).getTime())
    .filter(time => !Number.isNaN(time));
  if (itemTimes.length === 0) return null;
  return new Date(Math.max(...itemTimes)).toISOString();
}

function getOrderServedAt(order) {
  const itemTimes = (order.items || [])
    .map(item => item.served_at)
    .filter(Boolean)
    .map(time => new Date(time).getTime())
    .filter(time => !Number.isNaN(time));
  if (itemTimes.length === 0) return order.status === 'served' ? getOrderFinishedAt(order) : null;
  return new Date(Math.max(...itemTimes)).toISOString();
}

// 颜色映射算法（对应不同的超时等级）
function getETAColorClass(order, now) {
  if (order.status === 'ready') return 'eta-green';
  if (!order.estimated_finish_at) return '';
  const estTime = new Date(order.estimated_finish_at).getTime();
  const createdTime = new Date(order.created_at).getTime();
  const totalDuration = estTime - createdTime;
  const elapsed = now - createdTime;

  if (now > estTime) {
    const diffMin = (now - estTime) / 60000;
    return diffMin > 5 ? 'eta-critical-flash' : 'eta-overtime-flash';
  }
  // 接近预计时间 (80% 进度以上)
  if (totalDuration > 0 && elapsed / totalDuration >= 0.8) {
    return 'eta-warning-class';
  }
  return 'eta-normal-class';
}

export default function App() {
  const [activeTab, setActiveTab] = useState('foh'); // foh, queue, kds, admin
  const [adminSubTab, setAdminSubTab] = useState('stats'); // stats, orders, menu, config
  const [isAdminUnlocked, setIsAdminUnlocked] = useState(() => {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem('adminUnlocked') === 'true';
  });
  const [adminPasswordModalOpen, setAdminPasswordModalOpen] = useState(false);
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [adminPasswordError, setAdminPasswordError] = useState('');
  const [expandedKdsSumItem, setExpandedKdsSumItem] = useState(null); // 展开的合并菜品名
  
  // 从 SSE 实时获取的状态
  const [orders, setOrders] = useState([]);
  const [menu, setMenu] = useState([]);
  const [stations, setStations] = useState([]);
  const [config, setConfig] = useState(null);
  const [isConnected, setIsConnected] = useState(false);

  // 统计大盘数据
  const [stats, setStats] = useState(null);
  const [adminOrderFilter, setAdminOrderFilter] = useState('all');
  const [adminOrderSearch, setAdminOrderSearch] = useState('');
  const [expandedAdminOrderId, setExpandedAdminOrderId] = useState(null);

  // 前厅 FOH 状态
  const [fohCategory, setFohCategory] = useState('全部');
  const [cart, setCart] = useState([]); // { menu_item_id, quantity, remark, cooking_degree }
  const [fohDiningType, setFohDiningType] = useState('dine_in');
  const [fohTableNo, setFohTableNo] = useState('');
  const [fohPeopleCount, setFohPeopleCount] = useState(2);
  const [fohOrderRemark, setFohOrderRemark] = useState('');
  const [degreeSelectModal, setDegreeSelectModal] = useState(null); // { item, quantity }

  // 后厨 KDS 异常弹窗状态
  const [abnormalModal, setAbnormalModal] = useState(null); // { orderId, itemId }
  const [abnormalReason, setAbnormalReason] = useState('');

  // 毫秒级时间跳动
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // SSE 连接与自动重连
  useEffect(() => {
    let eventSource;
    function connect() {
      console.log('Connecting to SSE events...');
      eventSource = new EventSource(getApiUrl('/api/events'));

      eventSource.onopen = () => {
        setIsConnected(true);
      };

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          setOrders(data.orders || []);
          setMenu(data.menu || []);
          setStations(data.kitchen_stations || []);
          setConfig(data.config || null);
        } catch (e) {
          console.error('Error parsing SSE data:', e);
        }
      };

      eventSource.onerror = (err) => {
        console.error('SSE connection error, retrying...', err);
        setIsConnected(false);
        eventSource.close();
        setTimeout(connect, 3000); // 3秒后自动重连
      };
    }

    connect();
    return () => {
      if (eventSource) eventSource.close();
    };
  }, []);

  // 当 Tab 切换到数据大盘时，拉取统计数据
  useEffect(() => {
    if (activeTab === 'admin' && adminSubTab === 'stats') {
      fetchStats();
    }
  }, [activeTab, adminSubTab]);

  const fetchStats = async () => {
    try {
      const res = await fetch(getApiUrl('/api/stats'));
      const data = await res.json();
      setStats(data);
    } catch (err) {
      console.error('Failed to fetch stats:', err);
    }
  };

  // ==========================================
  // 前厅 (FOH) 交互逻辑
  // ==========================================
  const addToCart = (item) => {
    if (item.need_cooking_degree) {
      // 弹出熟度选择浮层
      setDegreeSelectModal({ item, quantity: 1 });
    } else {
      setCart(prev => {
        const existing = prev.find(i => i.menu_item_id === item.id && !i.cooking_degree);
        if (existing) {
          return prev.map(i => i === existing ? { ...i, quantity: i.quantity + 1 } : i);
        }
        return [...prev, { menu_item_id: item.id, quantity: 1, remark: '', cooking_degree: '' }];
      });
    }
  };

  const addDegreeToCart = (item, degree) => {
    setCart(prev => {
      const existing = prev.find(i => i.menu_item_id === item.id && i.cooking_degree === degree);
      if (existing) {
        return prev.map(i => i === existing ? { ...i, quantity: i.quantity + 1 } : i);
      }
      return [...prev, { menu_item_id: item.id, quantity: 1, remark: '', cooking_degree: degree }];
    });
    setDegreeSelectModal(null);
  };

  const removeFromCart = (menuItemId, degree) => {
    setCart(prev => {
      const existing = prev.find(i => i.menu_item_id === menuItemId && i.cooking_degree === degree);
      if (!existing) return prev;
      if (existing.quantity > 1) {
        return prev.map(i => i === existing ? { ...i, quantity: i.quantity - 1 } : i);
      }
      return prev.filter(i => i !== existing);
    });
  };

  const updateCartItemRemark = (menuItemId, degree, val) => {
    setCart(prev => prev.map(i => 
      i.menu_item_id === menuItemId && i.cooking_degree === degree ? { ...i, remark: val } : i
    ));
  };

  const clearOrderEntry = () => {
    setCart([]);
    setFohDiningType('dine_in');
    setFohTableNo('');
    setFohPeopleCount(2);
    setFohOrderRemark('');
  };

  const submitOrder = async () => {
    if (!fohTableNo.trim()) {
      alert('请输入桌号！');
      return;
    }
    if (cart.length === 0) {
      alert('购物车为空！');
      return;
    }

    const payload = {
      table_no: fohTableNo,
      people_count: fohPeopleCount,
      dining_type: fohDiningType,
      remark: fohOrderRemark,
      items: cart.map(i => ({
        menu_item_id: i.menu_item_id,
        quantity: i.quantity,
        remark: i.cooking_degree ? `${i.cooking_degree} / ${i.remark}` : i.remark
      }))
    };

    try {
      const res = await fetch(getApiUrl('/api/orders'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        clearOrderEntry();
      } else {
        alert('提交订单失败');
      }
    } catch (err) {
      console.error(err);
      alert('提交订单出错');
    }
  };

  const triggerRushOrder = async (orderId, currentPriority) => {
    try {
      await fetch(getApiUrl(`/api/orders/${orderId}/rush`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priority: currentPriority === 'rush' ? 'normal' : 'rush' })
      });
    } catch (err) {
      console.error(err);
    }
  };

  const triggerConfirmServed = async (orderId) => {
    try {
      await fetch(getApiUrl(`/api/orders/${orderId}/status`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'served' })
      });
    } catch (err) {
      console.error(err);
    }
  };

  // ==========================================
  // 后厨 (KDS) 交互逻辑
  // ==========================================
  const triggerUpdateOrderStatus = async (orderId, status) => {
    try {
      await fetch(getApiUrl(`/api/orders/${orderId}/status`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
    } catch (err) {
      console.error(err);
    }
  };

  const triggerUpdateItemStatus = async (orderId, itemId, status, reason = '') => {
    try {
      await fetch(getApiUrl(`/api/orders/${orderId}/items/${itemId}/status`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, reason })
      });
      setAbnormalModal(null);
      setAbnormalReason('');
    } catch (err) {
      console.error(err);
    }
  };

  const handleBulkUpdateStatus = async (instances, targetStatus) => {
    const itemIds = instances.map(inst => ({
      order_id: inst.orderId,
      item_id: inst.itemId
    }));

    try {
      const res = await fetch(getApiUrl('/api/orders/items/bulk-status'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_ids: itemIds, status: targetStatus })
      });
      if (!res.ok) {
        alert('批量更新失败');
      }
    } catch (err) {
      console.error('Failed to bulk update status:', err);
      alert('批量操作出错');
    }
  };

  const handleKdsConfigChange = async (field, val) => {
    try {
      await fetch(getApiUrl('/api/config'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: val })
      });
    } catch (err) {
      console.error(err);
    }
  };

  // ==========================================
  // 数据大盘 (Admin) 交互逻辑
  // ==========================================
  const handleToggleMenuStatus = async (item) => {
    try {
      await fetch(getApiUrl(`/api/menu/${item.id}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !item.active })
      });
    } catch (err) {
      console.error(err);
    }
  };

  const handleUpdateMenuTime = async (itemId, minutes) => {
    if (isNaN(minutes) || minutes <= 0) return;
    try {
      await fetch(getApiUrl(`/api/menu/${itemId}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_minutes: Number(minutes) })
      });
      fetchStats();
    } catch (err) {
      console.error(err);
    }
  };

  const handleUpdateMenuField = async (itemId, field, value) => {
    try {
      await fetch(getApiUrl(`/api/menu/${itemId}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: field === 'price' || field === 'cost' ? Number(value) || 0 : value })
      });
    } catch (err) {
      console.error(err);
    }
  };

  // ==========================================
  // 渲染函数集
  // ==========================================

  // 1. 顶部全局导航
  const openAdminGate = () => {
    if (isAdminUnlocked) {
      setActiveTab('admin');
      return;
    }
    setAdminPasswordInput('');
    setAdminPasswordError('');
    setAdminPasswordModalOpen(true);
  };

  const submitAdminPassword = (event) => {
    event.preventDefault();
    if (adminPasswordInput === ADMIN_PASSWORD) {
      setIsAdminUnlocked(true);
      sessionStorage.setItem('adminUnlocked', 'true');
      setAdminPasswordModalOpen(false);
      setAdminPasswordInput('');
      setAdminPasswordError('');
      setActiveTab('admin');
      return;
    }
    setAdminPasswordError('密码错误，请重试');
  };

  const closeAdminPasswordModal = () => {
    setAdminPasswordModalOpen(false);
    setAdminPasswordInput('');
    setAdminPasswordError('');
  };

  const renderHeader = () => {
    const isDark = activeTab === 'kds';
    return (
      <header className="app-header">
        <div className="logo-section">
          <span className="logo-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false">
              <path d="M17 21a1 1 0 0 0 1-1v-5.35c0-.457.316-.844.727-1.041a4 4 0 0 0-2.134-7.589 5 5 0 0 0-9.186 0 4 4 0 0 0-2.134 7.588c.411.198.727.585.727 1.041V20a1 1 0 0 0 1 1Z" />
              <path d="M6 17h12" />
            </svg>
          </span>
          <span className="logo-title">帝星咖啡</span>
        </div>
        <div className="nav-links">
          <button 
            className={`nav-btn ${activeTab === 'foh' ? 'active' : ''}`}
            onClick={() => setActiveTab('foh')}
          >
            <span className="nav-icon">▦</span>
            <span>下单</span>
          </button>
          <button 
            className={`nav-btn ${activeTab === 'queue' ? 'active' : ''}`}
            onClick={() => setActiveTab('queue')}
          >
            <span className="nav-icon">◴</span>
            <span>出餐</span>
          </button>
          <button 
            className={`nav-btn ${activeTab === 'kds' ? 'active' : ''}`}
            onClick={() => setActiveTab('kds')}
          >
            <span className="nav-icon">♨</span>
            <span>后厨</span>
          </button>
        </div>
        <div className="system-status">
          <div className="sync-indicator">
            <span className={isConnected ? "sync-dot" : "sync-dot offline"}></span>
            <span>{isConnected ? "实时同步中" : "服务器连接中断"}</span>
          </div>
          <button
            className={`admin-entry-btn ${activeTab === 'admin' ? 'active' : ''}`}
            onClick={openAdminGate}
          >
            配置
          </button>
        </div>
      </header>
    );
  };

  // 2. 前厅页面 (FOH)
  const renderFOH = () => {
    const categories = ['全部', ...new Set(menu.map(m => m.category))];
    const filteredMenu = fohCategory === '全部' 
      ? menu 
      : menu.filter(m => m.category === fohCategory);

    return (
      <div className="foh-container order-only">
        {/* 上半部分：录单系统 + 购物车 并排等高 */}
        <div className="foh-top-row">
          <div className="foh-left">
            {/* 点单菜单 */}
            <div className="menu-section">
              <div className="section-title-bar">
                <h2 className="section-title">🍕 录单系统</h2>
              </div>
              
              <div className="menu-categories">
                {categories.map(cat => (
                  <button
                    key={cat}
                    className={`category-pill ${fohCategory === cat ? 'active' : ''}`}
                    onClick={() => setFohCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <div className="menu-grid">
                {filteredMenu.map(item => {
                  const cartQty = cart
                    .filter(c => c.menu_item_id === item.id)
                    .reduce((sum, c) => sum + c.quantity, 0);

                  return (
                    <div
                      key={item.id}
                      className={`menu-card ${cartQty > 0 ? 'selected' : ''} ${!item.active ? 'out-of-stock' : ''}`}
                      onClick={() => item.active && addToCart(item)}
                      role="button"
                      tabIndex={item.active ? 0 : -1}
                      onKeyDown={e => {
                        if (item.active && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          addToCart(item);
                        }
                      }}
                    >
                      {cartQty > 0 && <span className="menu-card-qty-badge">{cartQty}</span>}
                      <div className="menu-card-image-wrap">
                        <img
                          className="menu-card-image"
                          src={getApiUrl(item.image || '/menu-placeholder.svg')}
                          alt={item.name}
                          loading="lazy"
                          onError={e => {
                            e.currentTarget.src = getApiUrl('/menu-placeholder.svg');
                          }}
                        />
                      </div>
                      <div className="menu-card-info">
                        <h3 className="menu-card-name">{item.name}</h3>
                        <div className="menu-card-price">¥{Number(item.price || 0).toFixed(2)}</div>
                        {!item.active && (
                          <span className="menu-card-soldout">估清停售</span>
                        )}
                      </div>
                      <span className="menu-card-time-badge">⏱ {item.base_minutes}分钟</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 右半部分：下单录入面板 */}
          <div className="foh-right">
            <div className="cart-header">
              <h2 className="cart-title">🛒 录单购物车</h2>
            </div>
            
            <div className="cart-meta-form">
              <div className="form-group dining-type-group">
                <label>用餐方式</label>
                <div className="dining-toggle" role="group" aria-label="用餐方式">
                  <button
                    type="button"
                    className={fohDiningType === 'dine_in' ? 'active' : ''}
                    onClick={() => setFohDiningType('dine_in')}
                  >
                    堂食
                  </button>
                  <button
                    type="button"
                    className={fohDiningType === 'takeaway' ? 'active' : ''}
                    onClick={() => setFohDiningType('takeaway')}
                  >
                    打包
                  </button>
                </div>
              </div>
              <div className="form-group">
                <label>桌号 *</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="例如: A03"
                  value={fohTableNo}
                  onChange={e => setFohTableNo(e.target.value.toUpperCase())}
                />
              </div>
              <div className="form-group">
                <label>用餐人数</label>
                <input
                  type="number"
                  className="form-input"
                  min="1"
                  max="20"
                  value={fohPeopleCount}
                  onChange={e => setFohPeopleCount(e.target.value)}
                />
              </div>
              <div className="form-group order-remark-group">
                <label>整单备注</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="例如: 儿童餐先上、打包"
                  value={fohOrderRemark}
                  onChange={e => setFohOrderRemark(e.target.value)}
                />
              </div>
            </div>

            <div className="cart-items-wrapper">
              {cart.length === 0 ? (
                <div className="cart-empty">
                  <span className="cart-empty-icon">🛒</span>
                  <span>请从左侧点选菜品</span>
                </div>
              ) : (
                cart.map((cartItem, index) => {
                  const menuItem = menu.find(m => m.id === cartItem.menu_item_id);
                  if (!menuItem) return null;

                  return (
                    <div key={index} className="cart-item">
                      <div className="cart-item-top">
                        <span className="cart-item-name">
                          {menuItem.name}
                          {cartItem.cooking_degree && (
                            <span className="cart-item-spec">{cartItem.cooking_degree}</span>
                          )}
                        </span>
                        <div className="quantity-control">
                          <button 
                            className="btn-circle"
                            onClick={() => removeFromCart(cartItem.menu_item_id, cartItem.cooking_degree)}
                          >
                            -
                          </button>
                          <span style={{ fontWeight: 600 }}>{cartItem.quantity}</span>
                          <button 
                            className="btn-circle"
                            onClick={() => {
                              setCart(prev => prev.map((item, idx) => 
                                idx === index ? { ...item, quantity: item.quantity + 1 } : item
                              ));
                            }}
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        className="cart-item-remark-input"
                        placeholder="添加单品备注（如: 不要香菜、打包）"
                        value={cartItem.remark}
                        onChange={e => updateCartItemRemark(cartItem.menu_item_id, cartItem.cooking_degree, e.target.value)}
                      />
                    </div>
                  );
                })
              )}
            </div>

            <div className="cart-footer">
              <button
                className="btn-secondary"
                disabled={cart.length === 0 && !fohTableNo && !fohOrderRemark}
                onClick={clearOrderEntry}
              >
                清除录单
              </button>
              <button
                className="btn-primary"
                disabled={cart.length === 0 || !fohTableNo}
                onClick={submitOrder}
              >
                <span className="send-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" focusable="false">
                    <path d="M21 3 9.5 14.5" />
                    <path d="m21 3-7 18-4.5-6.5L3 10l18-7Z" />
                  </svg>
                </span>
                <span>发送后厨制作</span>
              </button>
            </div>
          </div>
        </div>

        {/* 牛排熟度选择模态框 */}
        {degreeSelectModal && (
          <div className="modal-overlay">
            <div className="modal-content">
              <div className="modal-title">🍖 请确认熟度 [{degreeSelectModal.item.name}]</div>
              <div className="modal-options">
                {(degreeSelectModal.item.remarks || ['三分熟', '五分熟', '七分熟', '全熟']).map(degree => (
                  <button
                    key={degree}
                    className="modal-opt-btn"
                    onClick={() => addDegreeToCart(degreeSelectModal.item, degree)}
                  >
                    {degree}
                  </button>
                ))}
              </div>
              <button className="kds-btn secondary" onClick={() => setDegreeSelectModal(null)}>取消</button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderQueue = () => {
    const fohActiveOrders = orders
      .filter(o => o.status !== 'served' && o.status !== 'cancelled')
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    return (
      <div className="queue-page">
        <div className="queue-section standalone">
          <div className="section-title-bar">
            <h2 className="section-title">⏱️ 前厅出餐实时队列 ({fohActiveOrders.length})</h2>
          </div>

          <div className="queue-table-wrapper">
            {fohActiveOrders.length === 0 ? (
              <div className="cart-empty">
                <span className="cart-empty-icon">✓</span>
                <span>暂无在做订单，所有桌已出餐</span>
              </div>
            ) : (
              <div className="queue-card-list">
                {fohActiveOrders.map(order => {
                  const elapsedStr = formatTimeElapsed(order.created_at, now);
                  const isReady = order.status === 'ready';
                  const etaData = formatEtaDisplay(order, now);
                  const warningClass = getETAColorClass(order, now);
                  const elapsedColor = getElapsedColorClass(order.created_at, now);

                  return (
                    <article key={order.id} className={`queue-order-card ${order.priority === 'rush' ? 'rush' : ''}`}>
                      <div className="queue-order-main">
                        <div className="queue-table-cell">
                          <span className="queue-label">桌号</span>
                          <span className="queue-table-no">{order.table_no}</span>
                          {order.priority === 'rush' && <span className="foh-rush-badge">催</span>}
                        </div>
                        <div className="queue-meta-cell">
                          <span className="queue-label">人数</span>
                          <strong>{order.people_count}人</strong>
                        </div>
                        <div className="queue-meta-cell">
                          <span className="queue-label">下单时间</span>
                          <strong>{new Date(order.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</strong>
                        </div>
                        <div className="queue-meta-cell">
                          <span className="queue-label">已等待</span>
                          <span className={`foh-elapsed-timer ${elapsedColor}`}>{elapsedStr}</span>
                        </div>
                        <div className="queue-meta-cell">
                          <span className="queue-label">状态</span>
                          <span className={`status-indicator ${order.status}`}>
                            {order.status === 'pending' && '待制作'}
                            {order.status === 'cooking' && '制作中'}
                            {order.status === 'part_finished' && '部分完成'}
                            {order.status === 'ready' && '可出餐 🔔'}
                            {order.status === 'served' && '已上菜'}
                          </span>
                        </div>
                        <div className="queue-meta-cell">
                          <span className="queue-label">{etaData.label}</span>
                          <strong className={warningClass}>{etaData.text}</strong>
                        </div>
                        <div className="queue-order-actions">
                          <button
                            className={`foh-rush-btn ${order.priority === 'rush' ? 'active' : ''}`}
                            onClick={() => triggerRushOrder(order.id, order.priority)}
                          >
                            {order.priority === 'rush' ? '取消催单' : '催单 🔥'}
                          </button>
                          {isReady && (
                            <button
                              className="kds-mini-btn finish-btn"
                              onClick={() => triggerConfirmServed(order.id)}
                            >
                              全部上菜 ✅
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="queue-order-items">
                        {(order.items || []).map(item => (
                          <div key={item.id} className={`queue-item-badge ${item.status} ${item.name.includes('水果拼盘') ? 'featured-dish' : ''}`}>
                            <span className="q-item-name">
                              {item.name}
                              {item.remark && <span className="q-item-remark"> ({item.remark})</span>}
                            </span>
                            <span className="q-item-qty">×{item.quantity}</span>
                                  <span className={`q-item-status-text ${item.status}`}>
                              {item.status === 'pending' && '待做'}
                              {item.status === 'cooking' && '在做 ⏳'}
                              {item.status === 'finished' && '可传 🔔'}
                              {item.status === 'served' && '已上 ✓'}
                              {item.status === 'abnormal' && '异常'}
                            </span>
                            {item.status === 'finished' && (
                              <button
                                className="q-item-serve-btn"
                                onClick={() => triggerUpdateItemStatus(order.id, item.id, 'served')}
                              >
                                传菜
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  // 3. 后厨看板 (KDS)
  const renderKDS = () => {
    // 过滤出未上菜和未退款的订单
    const kdsOrders = orders.filter(o => o.status !== 'served' && o.status !== 'cancelled');

    // 排序逻辑：
    // 1. 催单优先 (priority = 'rush')
    // 2. 超时订单 (已经超时)
    // 3. 正在制作中排在前面
    // 4. 同状态按下单时间升序排列
    const sortedKdsOrders = [...kdsOrders].sort((a, b) => {
      // 1. 催单排序
      if (a.priority === 'rush' && b.priority !== 'rush') return -1;
      if (a.priority !== 'rush' && b.priority === 'rush') return 1;

      // 2. 超时排序检测
      const aEst = a.estimated_finish_at ? new Date(a.estimated_finish_at).getTime() : Infinity;
      const bEst = b.estimated_finish_at ? new Date(b.estimated_finish_at).getTime() : Infinity;
      const aOvertime = now > aEst && a.status !== 'ready';
      const bOvertime = now > bEst && b.status !== 'ready';
      
      if (aOvertime && !bOvertime) return -1;
      if (!aOvertime && bOvertime) return 1;

      // 3. 状态排序 (cooking / part_finished 优先于 pending)
      const aActive = a.status === 'cooking' || a.status === 'part_finished';
      const bActive = b.status === 'cooking' || b.status === 'part_finished';
      if (aActive && !bActive) return -1;
      if (!aActive && bActive) return 1;

      // 4. 下单时间排序
      return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    });

    // 计算汇总信息
    const pendingCount = kdsOrders.filter(o => o.status === 'pending').length;
    const cookingCount = kdsOrders.filter(o => o.status === 'cooking' || o.status === 'part_finished').length;
    const readyCount = kdsOrders.filter(o => o.status === 'ready').length;

    // 待制作与制作中的菜品合并汇总
    const itemSummaryMap = {};
    sortedKdsOrders.forEach(order => {
      (order.items || []).forEach(item => {
        if (item.status !== 'finished' && item.status !== 'served') {
          if (!itemSummaryMap[item.name]) {
            itemSummaryMap[item.name] = {
              name: item.name,
              quantity: 0,
              pendingQuantity: 0,
              cookingQuantity: 0,
              abnormalQuantity: 0,
              instances: []
            };
          }
          itemSummaryMap[item.name].quantity += item.quantity;
          if (item.status === 'pending') {
            itemSummaryMap[item.name].pendingQuantity += item.quantity;
          } else if (item.status === 'cooking') {
            itemSummaryMap[item.name].cookingQuantity += item.quantity;
          } else if (item.status === 'abnormal') {
            itemSummaryMap[item.name].abnormalQuantity += item.quantity;
          }
          itemSummaryMap[item.name].instances.push({
            orderId: order.id,
            tableNo: order.table_no,
            itemId: item.id,
            quantity: item.quantity,
            status: item.status,
            remark: item.remark || ''
          });
        }
      });
    });
    const summarizedItems = Object.values(itemSummaryMap).sort((a, b) => b.quantity - a.quantity);

    return (
      <div className="kds-container">
        
        {/* KDS 控制栏 */}
        <div className="kds-control-bar">
          <div className="kds-title-section">
            <span className="kds-title">👨‍🍳 后厨出餐大屏 KDS</span>
            <div className="kds-stats-pills">
              <span className="kds-stat-pill">待制作: <span>{pendingCount}</span></span>
              <span className="kds-stat-pill">制作中: <span>{cookingCount}</span></span>
              <span className="kds-stat-pill">可出餐: <span>{readyCount}</span></span>
            </div>
          </div>

          <div className="kds-controls">
            {config && (
              <>
                <div className="control-group-kds">
                  <label>👥 上班人数：</label>
                  <input
                    type="number"
                    className="kds-select"
                    min="1"
                    max="5"
                    step="1"
                    value={config.worker_count ?? 2}
                    onChange={e => handleKdsConfigChange('worker_count', Number(e.target.value))}
                  />
                </div>
                <div className="control-group-kds">
                  <label>⚡ 单人并行：</label>
                  <input
                    type="number"
                    className="kds-select"
                    min="1"
                    max="5"
                    step="0.5"
                    value={config.multitasking_factor ?? 2}
                    onChange={e => handleKdsConfigChange('multitasking_factor', Number(e.target.value))}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        {/* 待合并制作汇总栏 */}
        <div className="kds-summary-bar">
          <div className="kds-summary-title">
            <span>🥞 跨订单重复菜品合并栏 (方便后厨合并加工)</span>
            {summarizedItems.filter(sumItem => sumItem.instances.length >= 2).length > 0 && (
              <span className="kds-sum-count-tag" style={{ marginLeft: '10px', background: 'var(--brand)', color: '#111827', padding: '2px 8px', borderRadius: '4px', fontSize: '10px' }}>
                发现 {summarizedItems.filter(sumItem => sumItem.instances.length >= 2).length} 种重复菜品
              </span>
            )}
          </div>
          {summarizedItems.filter(sumItem => sumItem.instances.length >= 2).length > 0 ? (
            <div className="kds-summary-list">
              {summarizedItems
                .filter(sumItem => sumItem.instances.length >= 2)
                .map(sumItem => {
                  const isExpanded = expandedKdsSumItem === sumItem.name;
                  const hasPending = sumItem.pendingQuantity > 0;
                  const hasCooking = sumItem.cookingQuantity > 0;
                  const isCurrentlyWorking = sumItem.cookingQuantity > 0;

                  return (
                    <div 
                      key={sumItem.name} 
                      className={`kds-summary-card ${isExpanded ? 'expanded' : ''} ${isCurrentlyWorking ? 'working' : ''}`}
                      onClick={(e) => {
                        if (e.target.tagName !== 'BUTTON' && !e.target.closest('button')) {
                          setExpandedKdsSumItem(isExpanded ? null : sumItem.name);
                        }
                      }}
                    >
                      <div className="kds-sum-header">
                        <div className="kds-sum-title-area">
                          <span className={`kds-sum-name ${sumItem.name.includes('水果拼盘') ? 'featured-dish' : ''}`} title={sumItem.name}>{sumItem.name}</span>
                        </div>
                        <span className="kds-sum-badge">×{sumItem.quantity}</span>
                      </div>

                      <div className="kds-sum-meta">
                        <div className="kds-sum-status-pills">
                          {sumItem.pendingQuantity > 0 && <span className="kds-sum-pill-val pending">待:{sumItem.pendingQuantity}</span>}
                          {sumItem.cookingQuantity > 0 && <span className="kds-sum-pill-val cooking">做:{sumItem.cookingQuantity}</span>}
                          {sumItem.abnormalQuantity > 0 && <span className="kds-sum-pill-val abnormal">异:{sumItem.abnormalQuantity}</span>}
                        </div>
                      </div>

                      <div className="kds-sum-actions">
                        {hasPending && (
                          <button 
                            className="kds-sum-btn start"
                            onClick={() => handleBulkUpdateStatus(sumItem.instances.filter(i => i.status === 'pending'), 'cooking')}
                          >
                            👨‍🍳 一键制作 ({sumItem.pendingQuantity})
                          </button>
                        )}
                        {hasCooking && (
                          <button 
                            className="kds-sum-btn finish"
                            onClick={() => handleBulkUpdateStatus(sumItem.instances.filter(i => i.status === 'cooking'), 'finished')}
                          >
                            ✓ 一键完成 ({sumItem.cookingQuantity})
                          </button>
                        )}
                      </div>

                      <div className="kds-sum-instances-drawer">
                        <div className="kds-sum-instances-list">
                          {sumItem.instances.map(inst => (
                            <div key={inst.itemId} className={`kds-sum-inst-row ${inst.status}`}>
                              <div className="inst-meta-col">
                                <span className="inst-table">{inst.tableNo}桌</span>
                                <span className="inst-qty">×{inst.quantity}</span>
                              </div>
                              <span className="inst-remark" title={inst.remark}>{inst.remark || '无备注'}</span>
                              <div className="inst-actions-col">
                                {inst.status === 'pending' && (
                                  <button 
                                    className="inst-action-btn start"
                                    onClick={() => triggerUpdateItemStatus(inst.orderId, inst.itemId, 'cooking')}
                                  >
                                    制作
                                  </button>
                                )}
                                {inst.status === 'cooking' && (
                                  <button 
                                    className="inst-action-btn finish"
                                    onClick={() => triggerUpdateItemStatus(inst.orderId, inst.itemId, 'finished')}
                                  >
                                    完成
                                  </button>
                                )}
                                {inst.status === 'abnormal' && (
                                  <button 
                                    className="inst-action-btn start"
                                    onClick={() => triggerUpdateItemStatus(inst.orderId, inst.itemId, 'cooking')}
                                  >
                                    重做
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                      
                      <div className="kds-sum-expand-indicator">
                        {isExpanded ? '收起详情 ▴' : '展开详情备注 ▾'}
                      </div>

                    </div>
                  );
                })}
            </div>
          ) : (
            <div className="kds-summary-empty-msg" style={{ padding: '12px', fontSize: '12px', color: '#6b7280', textAlign: 'center', background: '#f8fafc', border: '1px dashed #d1d5db', borderRadius: '6px' }}>
              ✨ 当前所有订单无跨桌/跨单的重复菜品，按订单独立制作即可。
            </div>
          )}
        </div>

        {/* 订单卡片列表 */}
        {sortedKdsOrders.length === 0 ? (
          <div className="kds-empty">
            <span className="kds-empty-icon">💤</span>
            <h2>后厨当前空闲，暂无待加工菜品</h2>
            <p>前厅录入订单后，订单将在此大屏实时显示。</p>
          </div>
        ) : (
          <div className="kds-grid">
            {sortedKdsOrders.map(order => {
              const elapsedStr = formatTimeElapsed(order.created_at, now);
              const etaData = formatEtaDisplay(order, now);
              
              const isRush = order.priority === 'rush';
              const isOvertime = etaData.isOver && order.status !== 'ready';
              const kdsElapsedColor = getElapsedColorClass(order.created_at, now);
              
              let cardClass = "kds-card";
              if (isRush) cardClass += " rush-card";
              if (isOvertime) cardClass += " overtime-card";

              return (
                <div key={order.id} className={cardClass}>
                  
                  {/* 卡片头部 */}
                  <div className="kds-card-header">
                    <div className="kds-card-header-top">
                      <span className="kds-card-table">
                        {order.table_no}
                        {isRush && <span className="foh-rush-badge" style={{ fontSize: '12px' }}>催</span>}
                      </span>
                      <span className="kds-card-order-id">#{order.id}</span>
                    </div>
                    <div className="kds-card-meta">
                      <span>人数: {order.people_count} 人</span>
                      <span>下单: {new Date(order.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  </div>

                  {/* 倒计时计时器 */}
                  <div className="kds-card-timer-section">
                    <div className="kds-timer-group">
                      <span className="kds-timer-label">已等时间</span>
                      <span className={`kds-timer-value kds-elapsed-color ${kdsElapsedColor}`}>
                        {elapsedStr}
                      </span>
                    </div>
                    <div className="kds-timer-group" style={{ alignItems: 'flex-end' }}>
                      <span className="kds-timer-label">
                        {etaData.label}
                      </span>
                      <span 
                        className="kds-timer-value" 
                        style={{ 
                          color: order.status === 'ready' 
                            ? '#34d399' 
                            : (etaData.isOver ? '#ef4444' : '#fbbf24') 
                        }}
                      >
                        {etaData.text}
                      </span>
                    </div>
                  </div>

                  {/* 菜品清单 */}
                  <div className="kds-card-items">
                    {order.items.map(item => {
                      const isItemFinished = item.status === 'finished' || item.status === 'served';
                      const isFeaturedItem = item.name.includes('水果拼盘');
                      return (
                        <div 
                          key={item.id} 
                          className={`kds-item-row ${item.status === 'finished' ? 'finished-item' : ''} ${item.status === 'served' ? 'served-item' : ''}`}
                        >
                          {(() => {
                            const summary = itemSummaryMap[item.name];
                            const isDuplicateItem = !isItemFinished && summary && summary.instances.length >= 2;
                            const otherOrdersCount = isDuplicateItem 
                              ? summary.instances.filter(inst => inst.orderId !== order.id).reduce((sum, inst) => sum + inst.quantity, 0)
                              : 0;

                            return (
                              <div className="kds-item-main">
                                <span className={`kds-item-name ${isFeaturedItem ? 'featured-dish' : ''}`}>
                                  {item.name}
                                  {otherOrdersCount > 0 && (
                                    <span className="kds-duplicate-badge" title={`其它单还有 ${otherOrdersCount} 份相同的待做`}>
                                      🔁 其它单×{otherOrdersCount}
                                    </span>
                                  )}
                                </span>
                                <span className="kds-item-qty">×{item.quantity}</span>
                              </div>
                            );
                          })()}
                          
                          {item.remark && <span className="kds-item-spec">{item.remark}</span>}
                          
                          <div className="kds-item-status-bar">
                            <div className="kds-item-status-actions">
                              <span className={`kds-item-status-text ${item.status}`}>
                                {item.status === 'pending' && '待制作'}
                                {item.status === 'cooking' && '制作中'}
                                {item.status === 'finished' && '已做好 (待传菜)'}
                                {item.status === 'served' && '已上菜 ✓'}
                                {item.status === 'abnormal' && `❌ 异常: ${item.abnormal_reason}`}
                              </span>
                              {!isItemFinished && (
                                <div className="kds-item-actions">
                                  {item.status === 'pending' && (
                                    <button 
                                      className="kds-mini-btn"
                                      onClick={() => triggerUpdateItemStatus(order.id, item.id, 'cooking')}
                                    >
                                      制作
                                    </button>
                                  )}
                                  {item.status === 'cooking' && (
                                    <>
                                      <button 
                                        className="kds-mini-btn finish-btn"
                                        onClick={() => triggerUpdateItemStatus(order.id, item.id, 'finished')}
                                      >
                                        完成
                                      </button>
                                      <button 
                                        className="kds-mini-btn danger-btn"
                                        onClick={() => setAbnormalModal({ orderId: order.id, itemId: item.id })}
                                      >
                                        异常
                                      </button>
                                    </>
                                  )}
                                  {item.status === 'abnormal' && (
                                    <button 
                                      className="kds-mini-btn"
                                      onClick={() => triggerUpdateItemStatus(order.id, item.id, 'cooking')}
                                    >
                                      重做/恢复
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 备注和整单操作 */}
                  {order.remark && (
                    <div style={{ padding: '8px 16px', background: '#fff7ed', fontSize: '12px', borderTop: '1px solid #fed7aa', color: '#c2410c' }}>
                      📢 整单备注: {order.remark}
                    </div>
                  )}

                  {(order.status === 'pending' || order.status === 'cooking' || order.status === 'part_finished') && (
                    <div className="kds-card-actions">
                      {order.status === 'pending' && (
                        <button
                          className="kds-btn primary"
                          onClick={() => triggerUpdateOrderStatus(order.id, 'cooking')}
                        >
                          🚀 整单开始制作
                        </button>
                      )}
                      {(order.status === 'cooking' || order.status === 'part_finished') && (
                        <button
                          className="kds-btn success"
                          onClick={() => triggerUpdateOrderStatus(order.id, 'ready')}
                        >
                          🔔 整单制作完成
                        </button>
                      )}
                    </div>
                  )}

                </div>
              );
            })}
          </div>
        )}

        {/* 异常标记模态框 */}
        {abnormalModal && (
          <div className="modal-overlay">
            <div className="modal-content">
              <div className="modal-title">⚠️ 标记菜品制作异常</div>
              <div className="modal-options" style={{ gap: '12px' }}>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary-light)' }}>
                  请选择或输入异常原因，订单的 ETA 预计时间将暂停或人工重算：
                </div>
                <button 
                  className="modal-opt-btn"
                  onClick={() => triggerUpdateItemStatus(abnormalModal.orderId, abnormalModal.itemId, 'abnormal', '缺料断货')}
                >
                  缺料断货 (停售)
                </button>
                <button 
                  className="modal-opt-btn"
                  onClick={() => triggerUpdateItemStatus(abnormalModal.orderId, abnormalModal.itemId, 'abnormal', '操作失误重做')}
                >
                  操作失误 (退火重做)
                </button>
                <button 
                  className="modal-opt-btn"
                  onClick={() => triggerUpdateItemStatus(abnormalModal.orderId, abnormalModal.itemId, 'abnormal', '顾客临时退改')}
                >
                  顾客退改 (暂缓制作)
                </button>

                <input
                  type="text"
                  className="modal-input"
                  placeholder="或者输入其它手写原因..."
                  value={abnormalReason}
                  onChange={e => setAbnormalReason(e.target.value)}
                />
              </div>
              <div className="modal-actions">
                <button className="kds-btn secondary" onClick={() => { setAbnormalModal(null); setAbnormalReason(''); }}>取消</button>
                <button 
                  className="kds-btn primary" 
                  style={{ width: 'auto', padding: '10px 20px' }}
                  disabled={!abnormalReason.trim()}
                  onClick={() => triggerUpdateItemStatus(abnormalModal.orderId, abnormalModal.itemId, 'abnormal', abnormalReason)}
                >
                  确认标记
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    );
  };

  // 4. 数据大盘与菜单后台 (Admin)
  const renderAdmin = () => {
    return (
      <div className="admin-container">
        
        {/* 左侧侧边栏 */}
        <aside className="admin-sidebar">
          <button 
            className={`admin-tab-btn ${adminSubTab === 'stats' ? 'active' : ''}`}
            onClick={() => setAdminSubTab('stats')}
          >
            📈 出餐数据大盘
          </button>
          <button 
            className={`admin-tab-btn ${adminSubTab === 'orders' ? 'active' : ''}`}
            onClick={() => setAdminSubTab('orders')}
          >
            🧾 订单查看
          </button>
          <button 
            className={`admin-tab-btn ${adminSubTab === 'menu' ? 'active' : ''}`}
            onClick={() => setAdminSubTab('menu')}
          >
            🍔 菜单耗时管理
          </button>
          <button 
            className={`admin-tab-btn ${adminSubTab === 'config' ? 'active' : ''}`}
            onClick={() => setAdminSubTab('config')}
          >
            ⚙️ 核心参数调整
          </button>
        </aside>

        {/* 右侧主内容区 */}
        <main className="admin-content">
          {adminSubTab === 'stats' && renderAdminStats()}
          {adminSubTab === 'orders' && renderAdminOrders()}
          {adminSubTab === 'menu' && renderAdminMenu()}
          {adminSubTab === 'config' && renderAdminConfig()}
        </main>
      </div>
    );
  };

  // 4.1 数据大盘看板子标签
  const renderAdminStats = () => {
    if (!stats) return <div>正在加载统计数据...</div>;

    const { summary, menu_suggestions, hourly_trend, station_load } = stats;

    // 寻找最忙工位
    let busiestStation = '无';
    let maxLoad = 0;
    Object.entries(station_load).forEach(([name, load]) => {
      if (load > maxLoad) {
        maxLoad = load;
        busiestStation = name;
      }
    });

    // 为 CSS Bar Chart 寻找最长耗时作为基准 (100%)
    const validSuggestions = menu_suggestions.filter(s => s.avg_actual_minutes !== null);
    const maxTime = Math.max(...validSuggestions.map(s => Math.max(s.base_minutes, s.avg_actual_minutes || 0)), 10);

    return (
      <>
        <div className="section-title-bar">
          <h2 className="section-title">📊 营业出餐数据看板</h2>
          <button className="suggest-btn" onClick={fetchStats}>🔄 刷新统计</button>
        </div>

        {/* KPI 卡片 */}
        <div className="kpi-row">
          <div className="kpi-card">
            <span className="kpi-label">今日总订单量</span>
            <span className="kpi-val">{summary.total_orders} 单</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">平均出餐耗时</span>
            <span className="kpi-val">{summary.avg_wait_minutes} 分钟</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">出餐超时率</span>
            <span className="kpi-val" style={{ color: summary.timeout_rate > 20 ? '#ef4444' : '#10b981' }}>
              {summary.timeout_rate}%
            </span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">最忙后厨工位</span>
            <span className="kpi-val" style={{ color: maxLoad > 0 ? '#fbbf24' : '#1f2937' }}>
              {busiestStation} ({maxLoad}分钟)
            </span>
          </div>
        </div>

        {/* 图表展示区 */}
        <div className="charts-grid">
          
          {/* 今日订单时段分布趋势 */}
          <div className="chart-box">
            <span className="chart-box-title">📈 24小时订单单量分布趋势 (折线图)</span>
            <div className="css-trend-chart">
              {hourly_trend.map((count, hour) => {
                const maxCount = Math.max(...hourly_trend, 1);
                const barHeight = (count / maxCount) * 100;
                return (
                  <div key={hour} className="css-trend-column">
                    <div className="css-trend-tooltip">{hour}点: {count}单</div>
                    <div className="css-trend-bar" style={{ height: `${barHeight}%` }}></div>
                    <span className="css-trend-label">{hour}h</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 工位当前负荷排队量 */}
          <div className="chart-box">
            <span className="chart-box-title">🔥 各后厨工位实时累积排队工作量 (分钟)</span>
            {Object.keys(station_load).length === 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '150px', color: '#9ca3af', fontSize: '13px' }}>
                当前所有工位空闲，无积压工作
              </div>
            ) : (
              <div className="css-bar-chart">
                {Object.entries(station_load).map(([name, load]) => {
                  const maxLoadVal = Math.max(...Object.values(station_load), 10);
                  const fillHeight = (load / maxLoadVal) * 120;
                  return (
                    <div key={name} className="css-bar-column">
                      <span className="css-bar-val-hint">{load}m</span>
                      <div className="css-bar-fill-wrapper">
                        <div className={`css-bar-fill ${load > 30 ? 'warning' : ''}`} style={{ height: `${fillHeight}px` }}></div>
                      </div>
                      <span className="css-bar-label">{name}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 出餐时效校准建议 */}
        <div className="chart-box">
          <span className="chart-box-title">⏱️ 基于真实出餐数据的标准制作时间校准建议</span>
          <table className="stats-table">
            <thead>
              <tr>
                <th>菜品名称</th>
                <th>当前标准配置时间</th>
                <th>今日实际平均耗时</th>
                <th>推荐调整</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {validSuggestions.length === 0 ? (
                <tr>
                  <td colSpan="5" style={{ textAlign: 'center', color: '#9ca3af' }}>暂无真实完成的菜品数据，请先流转订单</td>
                </tr>
              ) : (
                validSuggestions.map(item => {
                  const hasDeviation = item.avg_actual_minutes !== null && Math.abs((item.avg_actual_minutes || 0) - item.base_minutes) >= 2;
                  return (
                    <tr key={item.id}>
                      <td style={{ fontWeight: 700 }}>{item.name}</td>
                      <td>{item.base_minutes} 分钟</td>
                      <td style={{ color: hasDeviation ? '#ef4444' : '#10b981', fontWeight: 600 }}>
                        {item.avg_actual_minutes} 分钟
                      </td>
                      <td>
                        {hasDeviation ? (
                          <span style={{ color: '#f59e0b', fontWeight: 600 }}>建议调整至 {item.suggestion} 分钟</span>
                        ) : (
                          <span style={{ color: '#64748b' }}>保持现状</span>
                        )}
                      </td>
                      <td>
                        {hasDeviation && (
                          <button
                            className="suggest-btn"
                            onClick={() => handleUpdateMenuTime(item.id, item.suggestion)}
                          >
                            采纳并应用
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </>
    );
  };

  // 4.2 订单查看子标签
  const renderAdminOrders = () => {
    const search = adminOrderSearch.trim().toLowerCase();
    const sortedOrders = [...orders].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    const filteredOrders = sortedOrders.filter(order => {
      const isClosed = order.status === 'served' || order.status === 'cancelled';
      if (adminOrderFilter === 'active' && isClosed) return false;
      if (adminOrderFilter === 'closed' && !isClosed) return false;
      if (adminOrderFilter !== 'all' && adminOrderFilter !== 'active' && adminOrderFilter !== 'closed' && order.status !== adminOrderFilter) return false;
      if (!search) return true;
      const itemText = (order.items || []).map(item => `${item.name} ${item.remark || ''}`).join(' ').toLowerCase();
      return (
        String(order.id).toLowerCase().includes(search) ||
        String(order.table_no).toLowerCase().includes(search) ||
        String(order.remark || '').toLowerCase().includes(search) ||
        itemText.includes(search)
      );
    });

    const servedCount = orders.filter(order => order.status === 'served').length;
    const activeCount = orders.filter(order => order.status !== 'served' && order.status !== 'cancelled').length;
    const cancelledCount = orders.filter(order => order.status === 'cancelled').length;

    return (
      <>
        <div className="section-title-bar">
          <h2 className="section-title">🧾 订单查看</h2>
          <div className="admin-order-tools">
            <select className="form-input" value={adminOrderFilter} onChange={e => setAdminOrderFilter(e.target.value)}>
              <option value="all">全部订单</option>
              <option value="active">进行中</option>
              <option value="closed">已结束</option>
              <option value="pending">待制作</option>
              <option value="cooking">制作中</option>
              <option value="part_finished">部分完成</option>
              <option value="ready">可出餐</option>
              <option value="served">已上菜</option>
              <option value="cancelled">已取消</option>
            </select>
            <input
              className="form-input admin-order-search"
              value={adminOrderSearch}
              onChange={e => setAdminOrderSearch(e.target.value)}
              placeholder="搜索桌号、订单号、菜名、备注"
            />
          </div>
        </div>

        <div className="kpi-row">
          <div className="kpi-card">
            <span className="kpi-label">订单总数</span>
            <span className="kpi-val">{orders.length} 单</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">进行中</span>
            <span className="kpi-val">{activeCount} 单</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">已上菜</span>
            <span className="kpi-val">{servedCount} 单</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">已取消</span>
            <span className="kpi-val">{cancelledCount} 单</span>
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="cart-empty">
            <span className="cart-empty-icon">∅</span>
            <span>暂无符合条件的订单</span>
          </div>
        ) : (
          <div className="admin-order-list">
            {filteredOrders.map(order => {
              const finishedAt = getOrderFinishedAt(order);
              const servedAt = getOrderServedAt(order);
              const endAt = servedAt || finishedAt || (order.status === 'cancelled' ? order.updated_at : null);
              const totalQty = (order.items || []).reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
              const totalAmount = (order.items || []).reduce((sum, item) => {
                const menuItem = menu.find(m => m.id === item.menu_item_id);
                return sum + (Number(menuItem?.price || 0) * (Number(item.quantity) || 1));
              }, 0);
              const isExpanded = expandedAdminOrderId === order.id;

              return (
                <article key={order.id} className="admin-order-card">
                  <div className="admin-order-head">
                    <div>
                      <div className="admin-order-title">
                        <span>桌号 {order.table_no}</span>
                        <span className="admin-order-id">#{order.id}</span>
                      </div>
                      <div className="admin-order-sub">
                        {order.people_count}人 · {order.dining_type === 'takeaway' ? '打包' : '堂食'} · {totalQty} 份 · ¥{totalAmount.toFixed(2)}
                      </div>
                    </div>
                    <div className="admin-order-head-actions">
                      <span className={`status-indicator ${order.status}`}>{statusText[order.status] || order.status}</span>
                      <button
                        className="suggest-btn"
                        onClick={() => setExpandedAdminOrderId(isExpanded ? null : order.id)}
                      >
                        {isExpanded ? '收起详情' : '查看详情'}
                      </button>
                    </div>
                  </div>

                  <div className="admin-order-metrics">
                    <div><span>下单</span><strong>{formatDateTime(order.created_at)}</strong></div>
                    <div><span>开始制作</span><strong>{formatDateTime(order.started_at)}</strong></div>
                    <div><span>制作完成</span><strong>{formatDateTime(finishedAt)}</strong></div>
                    <div><span>上菜</span><strong>{formatDateTime(servedAt)}</strong></div>
                    <div><span>总用时</span><strong>{formatDuration(order.created_at, endAt || now)}</strong></div>
                    <div><span>后厨用时</span><strong>{formatDuration(order.started_at, finishedAt)}</strong></div>
                  </div>

                  {order.remark && <div className="admin-order-note">整单备注：{order.remark}</div>}

                  {isExpanded && (
                    <div className="admin-order-detail">
                      <div className="admin-order-detail-title">菜品制作明细</div>
                      <div className="admin-order-items">
                        {(order.items || []).map(item => (
                          <div key={item.id} className="admin-order-item">
                            <div>
                              <strong>{item.name} ×{item.quantity}</strong>
                              <span>{item.station} · 标时 {item.estimated_minutes || '--'} 分钟</span>
                              {item.remark && <em>{item.remark}</em>}
                              {item.abnormal_reason && <em className="danger">异常原因：{item.abnormal_reason}</em>}
                            </div>
                            <div className="admin-order-item-times">
                              <span className={`status-indicator ${item.status}`}>{statusText[item.status] || item.status}</span>
                              <small>制作 {formatDuration(item.started_at, item.finished_at)}</small>
                              <small>开始 {formatDateTime(item.started_at)}</small>
                              <small>完成 {formatDateTime(item.finished_at)}</small>
                              <small>上菜 {formatDateTime(item.served_at)}</small>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </>
    );
  };

  // 4.3 菜单管理子标签
  const renderAdminMenu = () => {
    return (
      <>
        <div className="section-title-bar">
          <h2 className="section-title">🍔 菜单制作标时管理</h2>
        </div>

        <table className="stats-table">
          <thead>
            <tr>
              <th>菜品名称</th>
              <th>分类</th>
              <th>价格</th>
              <th>成本</th>
              <th>图片</th>
              <th>分配工位</th>
              <th>标准耗时 (分钟)</th>
              <th>是否停售</th>
            </tr>
          </thead>
          <tbody>
            {menu.map(item => (
              <tr key={item.id} style={{ opacity: item.active ? 1 : 0.6 }}>
                <td style={{ fontWeight: 700 }}>{item.name}</td>
                <td>{item.category}</td>
                <td>
                  <input
                    type="number"
                    className="form-input"
                    style={{ width: '90px', padding: '4px 8px' }}
                    min="0"
                    step="0.01"
                    value={item.price ?? 0}
                    onChange={e => handleUpdateMenuField(item.id, 'price', e.target.value)}
                  />
                </td>
                <td>
                  <input
                    type="number"
                    className="form-input"
                    style={{ width: '90px', padding: '4px 8px' }}
                    min="0"
                    step="0.01"
                    value={item.cost ?? 0}
                    onChange={e => handleUpdateMenuField(item.id, 'cost', e.target.value)}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    className="form-input"
                    style={{ width: '180px', padding: '4px 8px' }}
                    value={item.image || ''}
                    placeholder="/menu-placeholder.svg"
                    onChange={e => handleUpdateMenuField(item.id, 'image', e.target.value)}
                  />
                </td>
                <td>
                  <span className="status-indicator pending" style={{ padding: '2px 8px' }}>
                    {item.station}
                  </span>
                </td>
                <td>
                  <input
                    type="number"
                    className="form-input"
                    style={{ width: '80px', padding: '4px 8px' }}
                    min="1"
                    value={item.base_minutes}
                    onChange={e => handleUpdateMenuTime(item.id, e.target.value)}
                  />
                </td>
                <td>
                  <button
                    className={`suggest-btn ${!item.active ? 'finish-btn' : ''}`}
                    style={{ borderColor: item.active ? '#fca5a5' : '#10b981', color: item.active ? '#ef4444' : '#10b981', background: 'transparent' }}
                    onClick={() => handleToggleMenuStatus(item)}
                  >
                    {item.active ? "下架估清" : "重新上架"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    );
  };

  // 4.3 核心配置子标签
  const renderAdminConfig = () => {
    if (!config) return <div>正在加载配置参数...</div>;

    return (
      <>
        <div className="section-title-bar">
          <h2 className="section-title">⚙️ 核心估算参数与并行能力</h2>
        </div>

        <div className="config-grid">
          <div className="config-card">
            <h3 className="config-card-title">👥 文档版全员调度参数</h3>
            <div className="eta-config-rows">
              <label>
                <span>上班人数 W</span>
                <input
                  type="number"
                  className="form-input"
                  min="1"
                  max="5"
                  step="1"
                  value={config.worker_count ?? 2}
                  onChange={e => handleKdsConfigChange('worker_count', Number(e.target.value))}
                />
              </label>
              <label>
                <span>单人并行系数 M</span>
                <input
                  type="number"
                  className="form-input"
                  min="1"
                  max="5"
                  step="0.5"
                  value={config.multitasking_factor ?? 2}
                  onChange={e => handleKdsConfigChange('multitasking_factor', Number(e.target.value))}
                />
              </label>
              <label>
                <span>全局缓冲 B (分钟)</span>
                <input
                  type="number"
                  className="form-input"
                  min="0"
                  max="30"
                  step="0.5"
                  value={config.buffer_minutes ?? 1.5}
                  onChange={e => handleKdsConfigChange('buffer_minutes', Number(e.target.value))}
                />
              </label>
            </div>
            <div className="config-help">
              总虚拟槽位 = 上班人数 W × 单人并行系数 M。系统按最早空闲槽位贪心派发菜品，整单 ETA 取最晚菜品完成时间再加缓冲。
            </div>
          </div>

          <div className="config-card">
            <h3 className="config-card-title">🥞 华夫饼机独占参数</h3>
            <div className="eta-config-rows">
              <label>
                <span>厨师介入时间 (分钟)</span>
                <input
                  type="number"
                  className="form-input"
                  min="0"
                  max="10"
                  step="0.5"
                  value={config.waffle_worker_minutes ?? 1}
                  onChange={e => handleKdsConfigChange('waffle_worker_minutes', Number(e.target.value))}
                />
              </label>
              <label>
                <span>机器闭锁时间 (分钟)</span>
                <input
                  type="number"
                  className="form-input"
                  min="1"
                  max="30"
                  step="0.5"
                  value={config.waffle_machine_minutes ?? 5}
                  onChange={e => handleKdsConfigChange('waffle_machine_minutes', Number(e.target.value))}
                />
              </label>
            </div>
            <div className="config-help">
              华夫饼需同时等待厨师槽位和机器空闲；厨师只占用介入时间，机器按闭锁时间串行排队。
            </div>
          </div>

          <div className="config-card">
            <h3 className="config-card-title">📐 当前计算结果</h3>
            <div className="eta-config-summary">
              <div><span>总虚拟槽位</span><strong>{Math.max(1, Math.round((config.worker_count ?? 2) * (config.multitasking_factor ?? 2)))}</strong></div>
              <div><span>人效衰减系数</span><strong>{(config.worker_count ?? 2) <= 2 ? '1.0' : (config.worker_count ?? 2) <= 4 ? '1.1' : '1.2'}</strong></div>
              <div><span>启用模型</span><strong>文档版全员调度</strong></div>
            </div>
          </div>
        </div>
      </>
    );
  };

  return (
    <div className="app-container">
      {renderHeader()}
      {activeTab === 'foh' && renderFOH()}
      {activeTab === 'queue' && renderQueue()}
      {activeTab === 'kds' && renderKDS()}
      {activeTab === 'admin' && isAdminUnlocked && renderAdmin()}
      {adminPasswordModalOpen && (
        <div className="modal-overlay">
          <form className="modal-content admin-password-modal" onSubmit={submitAdminPassword}>
            <div className="modal-title">配置与数据大盘访问验证</div>
            <div className="admin-password-hint">请输入管理密码后进入配置与数据大盘页面。</div>
            <input
              type="password"
              className="modal-input"
              placeholder="请输入密码"
              value={adminPasswordInput}
              autoFocus
              onChange={e => {
                setAdminPasswordInput(e.target.value);
                setAdminPasswordError('');
              }}
            />
            {adminPasswordError && (
              <div className="admin-password-error">{adminPasswordError}</div>
            )}
            <div className="modal-actions">
              <button type="button" className="kds-btn secondary" onClick={closeAdminPasswordModal}>取消</button>
              <button type="submit" className="kds-btn primary" style={{ width: 'auto', padding: '10px 20px' }}>进入</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
