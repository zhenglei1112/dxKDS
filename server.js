import express from 'express';
// vite 仅开发模式使用，延迟动态加载
import { db } from './server/db.js';
import { calculateETA } from './server/eta.js';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 检测是否为打包环境 (pkg 或 SEA)
const isPackaged = !!process.pkg || (process.execPath && !process.execPath.toLowerCase().endsWith('node.exe') && !process.execPath.toLowerCase().endsWith('node'));
// 打包环境下的基础目录（exe 所在目录）
const baseDir = isPackaged ? path.dirname(process.execPath) : __dirname;
// 检测是否为生产模式或已打包模式
const isProd = process.env.NODE_ENV === 'production' || isPackaged;

function normalizeEtaConfig(config = {}) {
  const numberOrDefault = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };

  return {
    worker_count: Math.min(5, Math.max(1, Math.round(numberOrDefault(config.worker_count, 2)))),
    multitasking_factor: Math.min(5, Math.max(1, numberOrDefault(config.multitasking_factor, 2))),
    buffer_minutes: Math.min(30, Math.max(0, numberOrDefault(config.buffer_minutes, 1.5))),
    waffle_worker_minutes: Math.min(10, Math.max(0, numberOrDefault(config.waffle_worker_minutes, 1))),
    waffle_machine_minutes: Math.min(30, Math.max(1, numberOrDefault(config.waffle_machine_minutes, 5)))
  };
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/favicon.ico', (req, res) => {
    const faviconPath = path.join(baseDir, 'favicon.ico');
    if (fs.existsSync(faviconPath)) {
      res.sendFile(faviconPath);
      return;
    }
    res.status(404).end();
  });

  // SSE 客户端连接池
  let clients = [];

  function createStatePayload(orders, menu, stations, config) {
    return {
      serverTime: new Date().toISOString(),
      orders,
      menu,
      kitchen_stations: stations,
      config
    };
  }

  // 广播状态更新
  function broadcast(data) {
    clients.forEach(client => {
      try {
        client.res.write(`data: ${JSON.stringify(data)}\n\n`);
      } catch (err) {
        console.error('Error broadcasting to client:', err);
      }
    });
  }

  // 辅助函数：触发全量 ETA 计算、保存并广播
  async function triggerUpdate() {
    try {
      const menu = await db.getMenu();
      const stations = await db.getStations();
      const config = await db.getConfig();
      const orders = await db.getOrders();

      const updatedOrders = calculateETA(orders, menu, stations, config);
      await db.saveOrders(updatedOrders);

      broadcast(createStatePayload(updatedOrders, menu, stations, config));
    } catch (err) {
      console.error('Error in triggerUpdate:', err);
    }
  }

  // ==========================================
  // SSE 实时推送通道
  // ==========================================
  app.get('/api/events', async (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });

    const client = { id: Date.now(), res };
    clients.push(client);

    // 建立连接时，立即推送一次最新数据
    try {
      const menu = await db.getMenu();
      const stations = await db.getStations();
      const config = await db.getConfig();
      const orders = await db.getOrders();
      
      // 先算一次最新的 ETA，防止时间流逝未更新
      const updatedOrders = calculateETA(orders, menu, stations, config);
      await db.saveOrders(updatedOrders);

      res.write(`data: ${JSON.stringify(createStatePayload(updatedOrders, menu, stations, config))}\n\n`);
    } catch (err) {
      console.error('Error sending initial state:', err);
    }

    req.on('close', () => {
      clients = clients.filter(c => c.id !== client.id);
    });
  });

  // ==========================================
  // REST API 接口
  // ==========================================

  // 1. 系统配置接口
  app.get('/api/state', async (req, res) => {
    const menu = await db.getMenu();
    const stations = await db.getStations();
    const config = await db.getConfig();
    const orders = await db.getOrders();
    const updatedOrders = calculateETA(orders, menu, stations, config);
    await db.saveOrders(updatedOrders);

    res.json(createStatePayload(updatedOrders, menu, stations, config));
  });

  app.get('/api/config', async (req, res) => {
    res.json(await db.getConfig());
  });

  app.put('/api/config', async (req, res) => {
    const currentConfig = await db.getConfig();
    const newConfig = normalizeEtaConfig({ ...currentConfig, ...req.body });
    await db.saveConfig(newConfig);
    await triggerUpdate();
    res.json({ success: true, config: newConfig });
  });

  // 2. 菜单管理接口
  app.get('/api/menu', async (req, res) => {
    res.json(await db.getMenu());
  });

  app.post('/api/menu', async (req, res) => {
    const menu = await db.getMenu();
    const newItem = {
      id: 'm_' + Date.now(),
      name: req.body.name,
      category: req.body.category || '其它',
      station: req.body.station || '热厨',
      base_minutes: Number(req.body.base_minutes) || 10,
      price: Number(req.body.price) || 0,
      cost: Number(req.body.cost) || 0,
      image: req.body.image || '/menu-placeholder.svg',
      need_cooking_degree: !!req.body.need_cooking_degree,
      remarks: req.body.remarks || [],
      active: true
    };
    menu.push(newItem);
    await db.saveMenu(menu);
    await triggerUpdate();
    res.json({ success: true, item: newItem });
  });

  app.put('/api/menu/:id', async (req, res) => {
    let menu = await db.getMenu();
    const index = menu.findIndex(item => item.id === req.params.id);
    if (index !== -1) {
      menu[index] = { ...menu[index], ...req.body };
      await db.saveMenu(menu);
      await triggerUpdate();
      res.json({ success: true, item: menu[index] });
    } else {
      res.status(404).json({ error: 'Item not found' });
    }
  });

  app.delete('/api/menu/:id', async (req, res) => {
    let menu = await db.getMenu();
    menu = menu.filter(item => item.id !== req.params.id);
    await db.saveMenu(menu);
    await triggerUpdate();
    res.json({ success: true });
  });

  // 3. 工位管理接口
  app.get('/api/stations', async (req, res) => {
    res.json(await db.getStations());
  });

  app.put('/api/stations/:id', async (req, res) => {
    let stations = await db.getStations();
    const index = stations.findIndex(s => s.id === req.params.id);
    if (index !== -1) {
      stations[index] = { ...stations[index], ...req.body };
      await db.saveStations(stations);
      await triggerUpdate();
      res.json({ success: true, station: stations[index] });
    } else {
      res.status(404).json({ error: 'Station not found' });
    }
  });

  // 4. 订单接口
  app.get('/api/orders', async (req, res) => {
    res.json(await db.getOrders());
  });

  // 下单
  app.post('/api/orders', async (req, res) => {
    const { table_no, people_count, dining_type, items, remark } = req.body;
    if (!table_no || !items || items.length === 0) {
      return res.status(400).json({ error: 'Invalid order parameters' });
    }

    const menu = await db.getMenu();
    const orders = await db.getOrders();
    const menuMap = new Map(menu.map(m => [m.id, m]));

    // 生成订单编号，如 #1001, #1002...
    const lastOrder = orders[orders.length - 1];
    let nextNum = 1001;
    if (lastOrder && lastOrder.id) {
      const cleanId = lastOrder.id.startsWith('#') ? lastOrder.id.substring(1) : lastOrder.id;
      const lastNum = parseInt(cleanId, 10);
      if (!isNaN(lastNum)) nextNum = lastNum + 1;
    }

    const orderId = String(nextNum);

    const orderItems = items.map((item, idx) => {
      const menuItem = menuMap.get(item.menu_item_id);
      return {
        id: `item_${Date.now()}_${idx}`,
        menu_item_id: item.menu_item_id,
        name: menuItem ? menuItem.name : '未知菜品',
        quantity: Number(item.quantity) || 1,
        price: menuItem ? Number(menuItem.price) || 0 : 0,
        cost: menuItem ? Number(menuItem.cost) || 0 : 0,
        station: menuItem ? menuItem.station : '热厨',
        estimated_minutes: menuItem ? menuItem.base_minutes : 10,
        status: 'pending', // pending, cooking, finished, abnormal
        remark: item.remark || ''
      };
    });

    const newOrder = {
      id: orderId,
      table_no,
      people_count: Number(people_count) || 1,
      dining_type: dining_type === 'takeaway' ? 'takeaway' : 'dine_in',
      created_at: new Date().toISOString(),
      started_at: null,
      actual_finish_at: null,
      status: 'pending', // pending, cooking, part_finished, ready, served, cancelled
      priority: 'normal', // normal, rush
      remark: remark || '',
      items: orderItems
    };

    orders.push(newOrder);
    await db.saveOrders(orders);
    await triggerUpdate();

    res.json({ success: true, order: newOrder });
  });

  // 更新订单整体状态
  app.put('/api/orders/:id/status', async (req, res) => {
    const orders = await db.getOrders();
    const index = orders.findIndex(o => o.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const order = orders[index];
    const newStatus = req.body.status; // pending, cooking, ready, served, cancelled
    const currentTimeStr = new Date().toISOString();

    order.status = newStatus;

    if (newStatus === 'cooking') {
      order.started_at = order.started_at || currentTimeStr;
      // 级联更新待制作的菜品为制作中
      order.items.forEach(item => {
        if (item.status === 'pending') {
          item.status = 'cooking';
          item.started_at = item.started_at || currentTimeStr;
        }
      });
    } else if (newStatus === 'ready') {
      order.actual_finish_at = currentTimeStr;
      // 级联更新未完成的菜品为已完成
      order.items.forEach(item => {
        if (item.status === 'pending' || item.status === 'cooking') {
          item.status = 'finished';
          item.finished_at = item.finished_at || currentTimeStr;
        }
      });
    } else if (newStatus === 'served') {
      if (!order.actual_finish_at) {
        order.actual_finish_at = currentTimeStr;
      }
      order.items.forEach(item => {
        item.status = 'served';
        item.finished_at = item.finished_at || currentTimeStr;
        item.served_at = item.served_at || currentTimeStr;
      });
    }

    await db.saveOrders(orders);
    await triggerUpdate();
    res.json({ success: true, order });
  });

  // 批量更新明细菜品状态
  app.put('/api/orders/items/bulk-status', async (req, res) => {
    const { item_ids, status } = req.body; // item_ids: [{ order_id, item_id }]
    if (!item_ids || !Array.isArray(item_ids) || !status) {
      return res.status(400).json({ error: 'Invalid parameters' });
    }

    const orders = await db.getOrders();
    const currentTimeStr = new Date().toISOString();

    item_ids.forEach(({ order_id, item_id }) => {
      const order = orders.find(o => o.id === order_id);
      if (!order) return;

      const item = order.items.find(it => it.id === item_id);
      if (!item) return;

      item.status = status;

      if (status === 'cooking') {
        item.started_at = item.started_at || currentTimeStr;
        // 如果订单还是待制作，自动升为制作中
        if (order.status === 'pending') {
          order.status = 'cooking';
          order.started_at = order.started_at || currentTimeStr;
        }
      } else if (status === 'finished') {
        item.finished_at = currentTimeStr;
        
        // 检查本单是否全部已完成制作 (即所有 item 状态为 finished 或 served)
        const allDone = order.items.every(it => it.status === 'finished' || it.status === 'served');
        const allServed = order.items.every(it => it.status === 'served');
        if (allServed) {
          order.status = 'served';
          order.actual_finish_at = order.actual_finish_at || currentTimeStr;
        } else if (allDone) {
          order.status = 'ready';
          order.actual_finish_at = order.actual_finish_at || currentTimeStr;
        } else {
          order.status = 'part_finished';
        }
      } else if (status === 'served') {
        item.served_at = item.served_at || currentTimeStr;
        
        // 检查本单是否全部已上桌
        const allServed = order.items.every(it => it.status === 'served');
        if (allServed) {
          order.status = 'served';
          order.actual_finish_at = order.actual_finish_at || currentTimeStr;
        } else {
          const allDone = order.items.every(it => it.status === 'finished' || it.status === 'served');
          if (allDone) {
            order.status = 'ready';
          } else {
            order.status = 'part_finished';
          }
        }
      }
    });

    await db.saveOrders(orders);
    await triggerUpdate();
    res.json({ success: true });
  });

  // 更新明细菜品状态
  app.put('/api/orders/:id/items/:itemId/status', async (req, res) => {
    const orders = await db.getOrders();
    const orderIndex = orders.findIndex(o => o.id === req.params.id);
    if (orderIndex === -1) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const order = orders[orderIndex];
    const itemIndex = order.items.findIndex(item => item.id === req.params.itemId);
    if (itemIndex === -1) {
      return res.status(404).json({ error: 'Order item not found' });
    }

    const item = order.items[itemIndex];
    const newStatus = req.body.status; // pending, cooking, finished, served, abnormal
    const currentTimeStr = new Date().toISOString();

    item.status = newStatus;

    if (newStatus === 'cooking') {
      item.started_at = item.started_at || currentTimeStr;
      // 如果订单还是待制作，自动升为制作中
      if (order.status === 'pending') {
        order.status = 'cooking';
        order.started_at = order.started_at || currentTimeStr;
      }
    } else if (newStatus === 'finished') {
      item.finished_at = currentTimeStr;
      
      const allDone = order.items.every(it => it.status === 'finished' || it.status === 'served');
      const allServed = order.items.every(it => it.status === 'served');
      if (allServed) {
        order.status = 'served';
        order.actual_finish_at = order.actual_finish_at || currentTimeStr;
      } else if (allDone) {
        order.status = 'ready';
        order.actual_finish_at = order.actual_finish_at || currentTimeStr;
      } else {
        order.status = 'part_finished';
      }
    } else if (newStatus === 'served') {
      item.served_at = currentTimeStr;
      
      const allServed = order.items.every(it => it.status === 'served');
      if (allServed) {
        order.status = 'served';
        order.actual_finish_at = order.actual_finish_at || currentTimeStr;
      } else {
        const allDone = order.items.every(it => it.status === 'finished' || it.status === 'served');
        if (allDone) {
          order.status = 'ready';
        } else {
          order.status = 'part_finished';
        }
      }
    } else if (newStatus === 'abnormal') {
      item.abnormal_reason = req.body.reason || '未备注异常';
    }

    await db.saveOrders(orders);
    await triggerUpdate();
    res.json({ success: true, order });
  });

  // 催单接口
  app.put('/api/orders/:id/rush', async (req, res) => {
    const orders = await db.getOrders();
    const index = orders.findIndex(o => o.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: 'Order not found' });
    }

    orders[index].priority = req.body.priority || 'rush'; // rush 或 normal
    await db.saveOrders(orders);
    await triggerUpdate();
    res.json({ success: true, order: orders[index] });
  });

  // 修改整单备注接口
  app.put('/api/orders/:id/remark', async (req, res) => {
    const orders = await db.getOrders();
    const index = orders.findIndex(o => o.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: 'Order not found' });
    }

    orders[index].remark = req.body.remark || '';
    await db.saveOrders(orders);
    await triggerUpdate();
    res.json({ success: true, order: orders[index] });
  });

  // 5. 数据统计接口
  app.get('/api/stats', async (req, res) => {
    const orders = await db.getOrders();
    const menu = await db.getMenu();

    // 筛选今日订单（为了演示，我们使用所有的订单，如果订单很多可以过滤时间）
    // 实际中可以过滤 created_at 属于今天
    const completedOrders = orders.filter(o => o.status === 'served' || o.status === 'ready');

    let totalWaitMs = 0;
    let timeoutCount = 0;

    completedOrders.forEach(o => {
      if (o.actual_finish_at) {
        const start = new Date(o.created_at).getTime();
        const end = new Date(o.actual_finish_at).getTime();
        const elapsed = end - start;
        totalWaitMs += elapsed;

        // 如果实际完成时间晚于计算的预计完成时间，算超时
        if (o.estimated_finish_at) {
          const est = new Date(o.estimated_finish_at).getTime();
          if (end > est) timeoutCount++;
        }
      }
    });

    const totalOrders = orders.length;
    const completedCount = completedOrders.length;
    const avgWaitMinutes = completedCount > 0 ? Math.round((totalWaitMs / completedCount) / 60 / 1000) : 0;
    const timeoutRate = completedCount > 0 ? Math.round((timeoutCount / completedCount) * 100) : 0;

    // 统计各菜品制作时长
    const itemStats = {};
    orders.forEach(o => {
      o.items.forEach(item => {
        if (item.status === 'finished' && item.started_at && item.finished_at) {
          const duration = (new Date(item.finished_at).getTime() - new Date(item.started_at).getTime()) / 60 / 1000;
          if (!itemStats[item.menu_item_id]) {
            itemStats[item.menu_item_id] = { count: 0, total_duration: 0 };
          }
          itemStats[item.menu_item_id].count += item.quantity;
          itemStats[item.menu_item_id].total_duration += duration * item.quantity;
        }
      });
    });

    const menuSuggestions = menu.map(m => {
      const stat = itemStats[m.id];
      const avgActual = stat ? Math.round((stat.total_duration / stat.count) * 10) / 10 : null;
      return {
        id: m.id,
        name: m.name,
        base_minutes: m.base_minutes,
        avg_actual_minutes: avgActual,
        suggestion: avgActual && Math.abs(avgActual - m.base_minutes) >= 2 
          ? Math.round(avgActual)
          : m.base_minutes
      };
    });

    // 统计每小时订单数（用于折线图趋势）
    const hourlyTrend = Array(24).fill(0);
    orders.forEach(o => {
      const hour = new Date(o.created_at).getHours();
      hourlyTrend[hour]++;
    });

    // 统计工位负载 (当前待制作和制作中菜品的总剩余分钟数)
    const stationLoad = {};
    const activeOrders = orders.filter(o => o.status !== 'served' && o.status !== 'cancelled');
    activeOrders.forEach(o => {
      o.items.forEach(item => {
        if (item.status === 'pending' || item.status === 'cooking') {
          const loadVal = item.estimated_minutes * item.quantity;
          stationLoad[item.station] = (stationLoad[item.station] || 0) + loadVal;
        }
      });
    });

    res.json({
      summary: {
        total_orders: totalOrders,
        completed_orders: completedCount,
        avg_wait_minutes: avgWaitMinutes,
        timeout_rate: timeoutRate
      },
      menu_suggestions: menuSuggestions,
      hourly_trend: hourlyTrend,
      station_load: stationLoad
    });
  });

  // ==========================================
  // 前端 Vite 中间件整合 / 静态托管
  // ==========================================
  if (!isProd) {
    console.log('Running in DEVELOPMENT mode. Initializing Vite middleware...');
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom'
    });
    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      const url = req.originalUrl;
      if (url.startsWith('/api')) {
        return next();
      }
      try {
        let template = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (err) {
        vite.ssrFixStacktrace(err);
        next(err);
      }
    });
  } else {
    console.log('Running in PRODUCTION mode. Serving static files from ./dist...');
    app.use(express.static(path.join(baseDir, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.join(baseDir, 'dist', 'index.html'));
    });
  }

  const port = process.env.PORT || 8088;
  app.listen(port, '0.0.0.0', () => {
    console.log(`==================================================`);
    console.log(` Restaurant KDS Server running at http://localhost:${port}`);
    console.log(` Local Network Access: http://192.168.192.251:${port}`);
    console.log(`==================================================`);
  });
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
});
