import React, { useMemo, useState, useEffect } from 'react';
import { useKdsState } from '../hooks/useKdsState';
import { createOrder, updateItemStatus, updateOrderStatus, updateRush, getApiUrl } from '../services/orderApi';
import './mobile.css';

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

const defaultCookingDegrees = ['三分熟', '五分熟', '七分熟', '全熟'];
const abnormalReasons = ['缺料断货', '操作失误重做', '顾客临时退改'];

function priceText(price) {
  const value = Number(price);
  return Number.isFinite(value) ? `¥${value.toFixed(2)}` : '¥0.00';
}

function minutesBetween(from, now) {
  if (!from) return 0;
  return Math.max(0, Math.floor((now - new Date(from).getTime()) / 60000));
}

function remainingText(order, now) {
  if (!order.estimated_finish_at) return '待估算';
  if (order.status === 'ready') return '待传菜';
  if (order.status === 'pending') {
    const estTime = new Date(order.estimated_finish_at);
    const diff = estTime.getTime() - now;
    if (diff <= 0) {
      const minutes = Math.ceil(Math.abs(diff) / 60000);
      return `超预计 ${minutes} 分钟`;
    }
    return `预计完成 ${estTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
  const diff = new Date(order.estimated_finish_at).getTime() - now;
  const minutes = Math.ceil(Math.abs(diff) / 60000);
  return diff < 0 ? `超时 ${minutes} 分钟` : `剩余 ${minutes} 分钟`;
}

function orderPriority(order, now) {
  const est = order.estimated_finish_at ? new Date(order.estimated_finish_at).getTime() : Infinity;
  const overtime = now > est && order.status !== 'ready';
  if (order.items?.some(item => item.status === 'abnormal')) return 0;
  if (order.priority === 'rush') return 1;
  if (overtime) return 2;
  if (order.status === 'cooking' || order.status === 'part_finished') return 3;
  if (order.status === 'pending') return 4;
  if (order.status === 'ready') return 5;
  return 6;
}

function sortActiveOrders(orders, now) {
  return [...orders].sort((a, b) => {
    const priorityDiff = orderPriority(a, now) - orderPriority(b, now);
    if (priorityDiff !== 0) return priorityDiff;
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });
}

function isActiveOrder(order) {
  return order.status !== 'served' && order.status !== 'cancelled';
}

function hasItemStatus(order, status) {
  return order.items?.some(item => item.status === status);
}

function getMobileCounts(orders) {
  const activeOrders = orders.filter(isActiveOrder);
  const pending = activeOrders.filter(order => hasItemStatus(order, 'pending')).length;
  const cooking = activeOrders.filter(order => (
    hasItemStatus(order, 'cooking') || order.status === 'cooking' || order.status === 'part_finished'
  )).length;
  const ready = activeOrders.filter(order => order.status === 'ready' || hasItemStatus(order, 'finished')).length;
  const abnormal = activeOrders.filter(order => hasItemStatus(order, 'abnormal')).length;
  const kitchenOrderIds = new Set(
    activeOrders
      .filter(order => (
        order.status === 'pending' ||
        order.status === 'cooking' ||
        order.status === 'part_finished' ||
        order.status === 'ready' ||
        hasItemStatus(order, 'pending') ||
        hasItemStatus(order, 'cooking') ||
        hasItemStatus(order, 'finished') ||
        hasItemStatus(order, 'abnormal')
      ))
      .map(order => order.id)
  );

  return {
    queue: activeOrders.length,
    pending,
    cooking,
    ready,
    abnormal,
    kitchen: kitchenOrderIds.size,
    runner: ready
  };
}

function CountBadge({ count }) {
  return <span className="mobile-tab-badge">{count}</span>;
}

function TabLabel({ children, count }) {
  return (
    <span className="mobile-tab-label">
      <span>{children}</span>
      <CountBadge count={count} />
    </span>
  );
}

function ConnectionBar({ connection }) {
  const label = connection === 'online' ? '在线' : connection === 'connecting' ? '连接中' : '已断开';
  return <span className={`mobile-connection ${connection}`}>同步状态：{label}</span>;
}

function MobileTabs({ current, counts }) {
  const mIndex = current.indexOf('/m/');
  const basePath = mIndex !== -1 ? current.substring(0, mIndex) : '';
  const tabs = [
    [basePath + '/m/foh', '前厅', counts.queue],
    [basePath + '/m/kitchen', '后厨', counts.kitchen],
    [basePath + '/m/runner', '传菜', counts.runner]
  ];

  return (
    <nav className="mobile-bottom-nav">
      {tabs.map(([href, label, count]) => (
        <a key={href} className={current === href ? 'active' : ''} href={href}>
          <TabLabel count={count}>{label}</TabLabel>
        </a>
      ))}
    </nav>
  );
}

function OrderCard({ order, now, children, itemActions }) {
  const isOvertime = order.estimated_finish_at && now > new Date(order.estimated_finish_at).getTime() && order.status !== 'ready';
  return (
    <article className={`mobile-order-card ${order.priority === 'rush' ? 'rush' : ''} ${isOvertime ? 'overtime' : ''}`}>
      <div className="mobile-card-head">
        <div>
          <div className="mobile-table">桌号 {order.table_no}</div>
          <div className="mobile-subtext">订单 #{order.id}</div>
        </div>
        <span className={`mobile-status ${order.status}`}>{statusText[order.status] || order.status}</span>
      </div>
      <div className="mobile-timers">
        <span>已等 {minutesBetween(order.created_at, now)} 分钟</span>
        <span>{remainingText(order, now)}</span>
      </div>
      {order.priority === 'rush' && <div className="mobile-rush-mark">已催单</div>}
      {order.remark && <div className="mobile-note">整单备注：{order.remark}</div>}
      <div className="mobile-items">
        {order.items?.map(item => (
          <div key={item.id} className={`mobile-item ${item.status} ${itemActions ? 'with-actions' : ''} ${item.name.includes('水果拼盘') ? 'featured-dish' : ''}`}>
            <span>{item.name} ×{item.quantity}</span>
            <em>{statusText[item.status] || item.status}</em>
            {item.remark && <small>{item.remark}</small>}
            {itemActions?.(item)}
          </div>
        ))}
      </div>
      {children}
    </article>
  );
}

function MobileFoh({ kds, now }) {
  const [tab, setTab] = useState('order');
  const [category, setCategory] = useState('全部');
  const [diningType, setDiningType] = useState('dine_in');
  const [tableNo, setTableNo] = useState('');
  const [peopleCount, setPeopleCount] = useState(2);
  const [remark, setRemark] = useState('');
  const [cart, setCart] = useState([]);
  const [message, setMessage] = useState('');
  const [degreeSelectItem, setDegreeSelectItem] = useState(null);
  const [cartOpen, setCartOpen] = useState(false);

  const categories = useMemo(() => ['全部', ...new Set(kds.menu.map(item => item.category))], [kds.menu]);
  const menu = category === '全部' ? kds.menu : kds.menu.filter(item => item.category === category);
  const activeOrders = sortActiveOrders(kds.orders.filter(o => o.status !== 'served' && o.status !== 'cancelled'), now);
  const counts = useMemo(() => getMobileCounts(kds.orders), [kds.orders]);
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  function addItem(item, degree = '') {
    if (item.need_cooking_degree && !degree) {
      setDegreeSelectItem(item);
      return;
    }
    setCart(prev => {
      const found = prev.find(row => row.menu_item_id === item.id && (row.cooking_degree || '') === degree);
      if (found) {
        return prev.map(row => row === found ? { ...row, quantity: row.quantity + 1 } : row);
      }
      return [...prev, { menu_item_id: item.id, name: item.name, quantity: 1, remark: '', cooking_degree: degree }];
    });
  }

  function removeItem(itemId, degree = '') {
    setCart(prev => prev.flatMap(row => {
      if (row.menu_item_id !== itemId || (row.cooking_degree || '') !== degree) return [row];
      if (row.quantity <= 1) return [];
      return [{ ...row, quantity: row.quantity - 1 }];
    }));
  }

  function updateCartRemark(itemId, degree, value) {
    setCart(prev => prev.map(row => (
      row.menu_item_id === itemId && (row.cooking_degree || '') === degree
        ? { ...row, remark: value }
        : row
    )));
  }

  function clearOrderEntry() {
    setCart([]);
    setDiningType('dine_in');
    setTableNo('');
    setPeopleCount(2);
    setRemark('');
    setDegreeSelectItem(null);
  }

  async function submitOrder() {
    if (!kds.isOnline) return setMessage('网络未连接，暂不能提交订单');
    if (!tableNo.trim()) return setMessage('请填写桌号');
    if (cart.length === 0) return setMessage('请先选择菜品');

    await createOrder({
      table_no: tableNo.trim().toUpperCase(),
      people_count: peopleCount,
      dining_type: diningType,
      remark,
      items: cart.map(({ menu_item_id, quantity, remark: itemRemark, cooking_degree }) => ({
        menu_item_id,
        quantity,
        remark: cooking_degree ? `${cooking_degree} / ${itemRemark}` : itemRemark
      }))
    });

    clearOrderEntry();
    setCartOpen(false);
    setMessage('订单已提交');
  }

  return (
    <main className="mobile-page">
      <div className="mobile-segment">
        <button className={tab === 'order' ? 'active' : ''} onClick={() => setTab('order')}>下单</button>
        <button className={tab === 'queue' ? 'active' : ''} onClick={() => setTab('queue')}>
          <TabLabel count={counts.queue}>队列</TabLabel>
        </button>
        <button className={tab === 'ready' ? 'active' : ''} onClick={() => setTab('ready')}>
          <TabLabel count={counts.ready}>可出餐</TabLabel>
        </button>
      </div>

      {message && <div className="mobile-toast">{message}</div>}

      {tab === 'order' && (
        <>
          <div className="mobile-category-row">
            {categories.map(cat => <button key={cat} className={cat === category ? 'active' : ''} onClick={() => setCategory(cat)}>{cat}</button>)}
          </div>

          <section className="mobile-menu-list">
            {menu.filter(item => item.active).map(item => {
              const selectedQty = cart
                .filter(row => row.menu_item_id === item.id)
                .reduce((sum, row) => sum + row.quantity, 0);
              return (
                <button
                  key={item.id}
                  className={`mobile-menu-card ${selectedQty ? 'selected' : ''}`}
                  onClick={() => addItem(item)}
                >
                  {selectedQty > 0 && <span className="mobile-menu-qty">{selectedQty}</span>}
                  <span className="mobile-menu-image">
                    {item.image ? <img src={getApiUrl(item.image)} alt={item.name} /> : <span aria-hidden="true">♨</span>}
                  </span>
                  <span className="mobile-menu-name">{item.name}</span>
                  <strong className="mobile-menu-price">{priceText(item.price)}</strong>
                  <small className="mobile-menu-time">⏱ {item.base_minutes}分钟</small>
                </button>
              );
            })}
          </section>

          <button className="mobile-cart-fab" onClick={() => setCartOpen(true)} aria-label="打开录单购物车">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="9" cy="21" r="1" />
              <circle cx="20" cy="21" r="1" />
              <path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6L23 6H6" />
            </svg>
            {cartCount > 0 && <span>{cartCount}</span>}
          </button>

          {cartOpen && (
            <div className="mobile-cart-sheet-backdrop" onClick={() => setCartOpen(false)}>
              <section className="mobile-cart mobile-cart-sheet" onClick={event => event.stopPropagation()}>
                <div className="mobile-cart-sheet-head">
                  <h2>录单购物车</h2>
                  <button onClick={() => setCartOpen(false)} aria-label="关闭录单购物车">×</button>
                </div>
                <section className="mobile-form mobile-cart-form">
                  <div className="mobile-dining-toggle" role="group" aria-label="用餐方式">
                    <button
                      type="button"
                      className={diningType === 'dine_in' ? 'active' : ''}
                      onClick={() => setDiningType('dine_in')}
                    >
                      堂食
                    </button>
                    <button
                      type="button"
                      className={diningType === 'takeaway' ? 'active' : ''}
                      onClick={() => setDiningType('takeaway')}
                    >
                      打包
                    </button>
                  </div>
                  <label>桌号<input value={tableNo} onChange={e => setTableNo(e.target.value)} placeholder="例如 A03" /></label>
                  <label>人数<input type="number" min="1" value={peopleCount} onChange={e => setPeopleCount(Number(e.target.value) || 1)} /></label>
                  <label className="wide">整单备注<input value={remark} onChange={e => setRemark(e.target.value)} placeholder="少冰、加急、忌口等" /></label>
                </section>
                {cart.length === 0 ? <p>还没有选择菜品</p> : cart.map(item => (
                  <div key={`${item.menu_item_id}-${item.cooking_degree || 'normal'}`} className="mobile-cart-row">
                    <div className="mobile-cart-row-main">
                      <span className="mobile-cart-name">{item.name}</span>
                      {item.cooking_degree && <small className="mobile-cart-spec">{item.cooking_degree}</small>}
                      <div className="mobile-cart-controls">
                        <button onClick={() => removeItem(item.menu_item_id, item.cooking_degree || '')}>-</button>
                        <b>{item.quantity}</b>
                        <button onClick={() => addItem({ id: item.menu_item_id, name: item.name }, item.cooking_degree || '')}>+</button>
                      </div>
                    </div>
                    <input
                      className="mobile-cart-remark"
                      value={item.remark}
                      onChange={event => updateCartRemark(item.menu_item_id, item.cooking_degree || '', event.target.value)}
                      placeholder="添加单品备注（如：不要香菜、打包）"
                    />
                  </div>
                ))}
                <div className="mobile-cart-footer">
                  <button className="mobile-secondary" disabled={cart.length === 0 && !tableNo && !remark} onClick={clearOrderEntry}>清除录单</button>
                  <button className="mobile-primary" disabled={!kds.isOnline || cart.length === 0 || !tableNo.trim()} onClick={submitOrder}>发送后厨制作</button>
                </div>
              </section>
            </div>
          )}

          {degreeSelectItem && (
            <div className="mobile-modal-backdrop">
              <div className="mobile-modal">
                <h3>请选择熟度</h3>
                <p>{degreeSelectItem.name}</p>
                <div className="mobile-modal-options">
                  {(degreeSelectItem.remarks || defaultCookingDegrees).map(degree => (
                    <button
                      key={degree}
                      onClick={() => {
                        addItem(degreeSelectItem, degree);
                        setDegreeSelectItem(null);
                      }}
                    >
                      {degree}
                    </button>
                  ))}
                </div>
                <button className="mobile-secondary" onClick={() => setDegreeSelectItem(null)}>取消</button>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'queue' && activeOrders.map(order => (
        <OrderCard key={order.id} order={order} now={now}>
          <div className="mobile-actions column">
            <button disabled={!kds.isOnline} onClick={() => updateRush(order.id, order.priority === 'rush' ? 'normal' : 'rush')}>
              {order.priority === 'rush' ? '取消催单' : '催单'}
            </button>
            {order.items?.filter(item => item.status === 'finished').map(item => (
              <div key={item.id} className="mobile-item-action">
                <span>{item.name} ×{item.quantity}</span>
                <button disabled={!kds.isOnline} onClick={() => updateItemStatus(order.id, item.id, 'served')}>单品已上</button>
              </div>
            ))}
            {order.status === 'ready' && (
              <button disabled={!kds.isOnline} onClick={() => updateOrderStatus(order.id, 'served')}>整单已上菜</button>
            )}
          </div>
        </OrderCard>
      ))}

      {tab === 'ready' && activeOrders.filter(o => o.status === 'ready' || o.items?.some(i => i.status === 'finished')).map(order => (
        <OrderCard key={order.id} order={order} now={now}>
          <div className="mobile-actions column">
            {order.items?.filter(item => item.status === 'finished').map(item => (
              <div key={item.id} className="mobile-item-action">
                <span>{item.name} ×{item.quantity}</span>
                <button disabled={!kds.isOnline} onClick={() => updateItemStatus(order.id, item.id, 'served')}>单品已上</button>
              </div>
            ))}
            <button disabled={!kds.isOnline} onClick={() => updateOrderStatus(order.id, 'served')}>整单已上菜</button>
          </div>
        </OrderCard>
      ))}
    </main>
  );
}

function MobileKitchen({ kds, now }) {
  const [abnormalTarget, setAbnormalTarget] = useState(null);
  const [customReason, setCustomReason] = useState('');
  const counts = useMemo(() => getMobileCounts(kds.orders), [kds.orders]);

  const orders = sortActiveOrders(kds.orders.filter(order => {
    if (order.status === 'served' || order.status === 'cancelled') return false;
    return (
      order.status === 'pending' ||
      order.status === 'cooking' ||
      order.status === 'part_finished' ||
      order.status === 'ready' ||
      order.items?.some(item => ['pending', 'cooking', 'finished', 'abnormal'].includes(item.status))
    );
  }), now);

  async function markAbnormal(reason) {
    if (!abnormalTarget) return;
    await updateItemStatus(abnormalTarget.orderId, abnormalTarget.itemId, 'abnormal', reason || '手机端标记异常');
    setAbnormalTarget(null);
    setCustomReason('');
  }

  return (
    <main className="mobile-page">
      <div className="mobile-kitchen-summary">
        <div className="pending"><TabLabel count={counts.pending}>待制作</TabLabel></div>
        <div className="cooking"><TabLabel count={counts.cooking}>制作中</TabLabel></div>
        <div className="ready"><TabLabel count={counts.ready}>可传菜</TabLabel></div>
        <div className="abnormal"><TabLabel count={counts.abnormal}>异常</TabLabel></div>
      </div>

      {orders.length === 0 && <div className="mobile-empty">当前暂无需要处理的订单</div>}

      {orders.map(order => (
        <OrderCard
          key={order.id}
          order={order}
          now={now}
          itemActions={item => (
            <div className="mobile-item-inline-actions">
              {item.status === 'pending' && <button className="start" disabled={!kds.isOnline} onClick={() => updateItemStatus(order.id, item.id, 'cooking')}>开始制作</button>}
              {item.status === 'cooking' && <button className="finish" disabled={!kds.isOnline} onClick={() => updateItemStatus(order.id, item.id, 'finished')}>完成制作</button>}
              {['pending', 'cooking'].includes(item.status) && <button className="danger compact" disabled={!kds.isOnline} onClick={() => setAbnormalTarget({ orderId: order.id, itemId: item.id, name: item.name })}>异常</button>}
              {item.status === 'abnormal' && <button className="recover" disabled={!kds.isOnline} onClick={() => updateItemStatus(order.id, item.id, 'cooking')}>恢复制作</button>}
            </div>
          )}
        >
          <div className="mobile-actions column">
            {order.status === 'pending' && (
              <button disabled={!kds.isOnline} onClick={() => updateOrderStatus(order.id, 'cooking')}>整单制作</button>
            )}
            {(order.status === 'cooking' || order.status === 'part_finished') && (
              <button disabled={!kds.isOnline} onClick={() => updateOrderStatus(order.id, 'ready')}>整单完成</button>
            )}
          </div>
        </OrderCard>
      ))}

      {abnormalTarget && (
        <div className="mobile-modal-backdrop">
          <div className="mobile-modal">
            <h3>标记异常</h3>
            <p>{abnormalTarget.name}</p>
            <div className="mobile-modal-options">
              {abnormalReasons.map(reason => (
                <button key={reason} onClick={() => markAbnormal(reason)}>{reason}</button>
              ))}
            </div>
            <input
              value={customReason}
              onChange={event => setCustomReason(event.target.value)}
              placeholder="其他原因"
            />
            <button disabled={!customReason.trim()} onClick={() => markAbnormal(customReason.trim())}>使用其他原因</button>
            <button className="mobile-secondary" onClick={() => setAbnormalTarget(null)}>取消</button>
          </div>
        </div>
      )}
    </main>
  );
}

function MobileRunner({ kds, now }) {
  const readyOrders = sortActiveOrders(kds.orders.filter(order => {
    if (order.status === 'served' || order.status === 'cancelled') return false;
    return order.status === 'ready' || order.items?.some(item => item.status === 'finished');
  }), now);

  return (
    <main className="mobile-page">
      {readyOrders.length === 0 && <div className="mobile-empty">暂无可出餐内容</div>}
      {readyOrders.map(order => (
        <OrderCard key={order.id} order={order} now={now}>
          <div className="mobile-actions column">
            {order.items.filter(item => item.status === 'finished').map(item => (
              <div key={item.id} className="mobile-item-action">
                <span>{item.name} ×{item.quantity}</span>
                <button disabled={!kds.isOnline} onClick={() => updateItemStatus(order.id, item.id, 'served')}>单品已上</button>
              </div>
            ))}
            <button disabled={!kds.isOnline} onClick={() => updateOrderStatus(order.id, 'served')}>整单已上菜</button>
          </div>
        </OrderCard>
      ))}
    </main>
  );
}

export default function MobileApp() {
  const kds = useKdsState();
  const [tick, setTick] = useState(Date.now());
  const path = window.location.pathname;
  const now = tick + kds.serverOffsetMs;
  const counts = useMemo(() => getMobileCounts(kds.orders), [kds.orders]);
  const title = path.includes('/m/kitchen') ? '后厨手机端' : path.includes('/m/runner') ? '传菜手机端' : '前厅手机端';

  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="mobile-shell">
      <header className="mobile-header">
        <h1>{title}</h1>
        <ConnectionBar connection={kds.connection} />
      </header>
      {path.includes('/m/kitchen') ? <MobileKitchen kds={kds} now={now} /> : path.includes('/m/runner') ? <MobileRunner kds={kds} now={now} /> : <MobileFoh kds={kds} now={now} />}
      <MobileTabs current={path} counts={counts} />
    </div>
  );
}
