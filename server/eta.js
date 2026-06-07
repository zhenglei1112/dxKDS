/**
 * ETA 动态估算引擎
 */

export function calculateETA(orders, menu, stations, config, currentTimeMs = Date.now()) {
  const { busy_mode, eta_mode, busy_factors, parallel_coefs, buffer_minutes } = config;
  const busyFactor = busy_factors[busy_mode] || 1.0;
  const parallelCoef = parallel_coefs[busy_mode] || 0.3;
  const bufferMs = (buffer_minutes || 3) * 60 * 1000;
  const minuteMs = 60 * 1000;

  // 辅助函数：将菜单项转成快速查找的 map
  const menuMap = new Map(menu.map(item => [item.id, item]));
  const stationMap = new Map(stations.map(st => [st.name, st]));
  const needsKitchenWork = (item) => item.status === 'pending' || item.status === 'cooking';

  // 过滤出未完成的订单进行计算。已上菜(served)和已退单(cancelled)不计算。
  // 按创建时间升序排序，以模拟排队顺序
  const activeOrders = orders
    .filter(o => o.status !== 'served' && o.status !== 'cancelled')
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  const activeCreatedTimes = activeOrders
    .map(o => new Date(o.created_at).getTime())
    .filter(t => !Number.isNaN(t));
  const scheduleStartMs = activeCreatedTimes.length > 0 ? Math.min(...activeCreatedTimes) : currentTimeMs;
  const activeKitchenItemCount = activeOrders.reduce((sum, order) => {
    return sum + (order.items || [])
      .filter(needsKitchenWork)
      .reduce((itemSum, item) => itemSum + (Number(item.quantity) || 1), 0);
  }, 0);
  const loadDelayMs = Math.min(activeKitchenItemCount, 12) * 0.5 * minuteMs;

  if (eta_mode === 'order_parallel') {
    // ==========================================
    // 模式 A：订单级并行折算模式
    // ==========================================
    let pendingCount = 0;
    
    // 先统计 pending 的订单数
    activeOrders.forEach(o => {
      if (o.status === 'pending') pendingCount++;
    });

    return orders.map(order => {
      if (order.status === 'served' || order.status === 'cancelled') {
        return order; // 保持不变
      }

      const orderItems = order.items || [];
      const unfinishedItems = orderItems.filter(needsKitchenWork);

      if (unfinishedItems.length === 0) {
        // 所有菜已做完，但可能还没点“可出餐”或“已上菜”
        return {
          ...order,
          estimated_finish_at: new Date(currentTimeMs).toISOString()
        };
      }

      // 计算每个未完成单品的时间（分钟 -> 毫秒）
      const itemTimes = unfinishedItems.map(item => {
        const menuItem = menuMap.get(item.menu_item_id);
        const baseMin = menuItem ? menuItem.base_minutes : 10;
        return baseMin * busyFactor * 60 * 1000;
      });

      // 最长单品时间
      const maxTime = Math.max(...itemTimes);
      // 其他菜品时间
      let othersTime = 0;
      unfinishedItems.forEach((item, idx) => {
        const menuItem = menuMap.get(item.menu_item_id);
        const baseMin = menuItem ? menuItem.base_minutes : 10;
        const totalItemTime = baseMin * busyFactor * 60 * 1000 * item.quantity;
        if (itemTimes[idx] === maxTime && item.quantity === 1) {
          // 如果是那个最长单品且数量为1，它的时间已经算在 maxTime 里面了
        } else if (itemTimes[idx] === maxTime && item.quantity > 1) {
          // 数量大于1，多出来的份数算作 others
          othersTime += baseMin * busyFactor * 60 * 1000 * (item.quantity - 1);
        } else {
          othersTime += totalItemTime;
        }
      });

      // 整单所需总时长
      const totalDuration = maxTime + othersTime * parallelCoef + bufferMs;

      let estFinishTime;
      const createdTime = new Date(order.created_at).getTime();

      if (order.status === 'pending') {
        // 排队修正：当前在其前面的排队订单数
        // 简单认为，在其下单之前的 pending 订单会带来排队延迟
        const index = activeOrders.findIndex(o => o.id === order.id);
        const priorPendingCount = activeOrders
          .slice(0, index)
          .filter(o => o.status === 'pending').length;
        
        const queueDelay = priorPendingCount * 2 * minuteMs + loadDelayMs; // 前置单量和当前活跃菜品都会增加排队压力
        const elapsedMs = Math.max(0, currentTimeMs - createdTime);
        estFinishTime = createdTime + queueDelay + totalDuration;

        // 已经等待过的订单不能每次刷新都从头重算；给一部分等待时间折抵，剩余至少保留 1 分钟。
        if (estFinishTime > currentTimeMs) {
          estFinishTime = Math.max(currentTimeMs + minuteMs, estFinishTime - elapsedMs * 0.35);
        }
      } else {
        // 制作中 (cooking / part_finished)
        const startTime = order.started_at ? new Date(order.started_at).getTime() : createdTime;
        // 预计完成 = 开始时间 + 总时长
        // 但不能早于 当前时间 + 剩余最长菜品时间
        const minRemainingTime = maxTime;
        const elapsedSinceStart = Math.max(0, currentTimeMs - startTime);
        estFinishTime = startTime + totalDuration;
        if (estFinishTime > currentTimeMs) {
          estFinishTime = Math.max(currentTimeMs + minRemainingTime, estFinishTime - elapsedSinceStart * 0.25);
        }
      }

      return {
        ...order,
        estimated_finish_at: new Date(estFinishTime).toISOString()
      };
    });
  } else {
    // ==========================================
    // 模式 B：工位排队估算模式 (仿真排队)
    // ==========================================
    // 记录每个工位当前的可用空闲时刻（毫秒时间戳）
    // 键为工位名称，值为时间戳
    const stationFreeTime = {};
    stations.forEach(st => {
      stationFreeTime[st.name] = scheduleStartMs;
    });

    // 已经开始制作的菜品，我们单独跟踪。
    // 为了让仿真准确，我们需要先处理正在制作中的菜品，因为它们已经占用了工位
    // 建立一个 map，用来保存每个订单里菜品的计算后完成时间
    const itemFinishTimes = {}; // key: orderId_itemId

    // 1. 第一轮遍历：处理所有已经开始制作的订单和菜品，更新工位 free time
    activeOrders.forEach(order => {
      const orderItems = order.items || [];
      const createdTime = new Date(order.created_at).getTime();
      const orderStartTime = order.started_at ? new Date(order.started_at).getTime() : createdTime;

      orderItems.forEach(item => {
        if (!needsKitchenWork(item)) {
          itemFinishTimes[`${order.id}_${item.id}`] = new Date(item.finished_at || currentTimeMs).getTime();
          return;
        }

        const menuItem = menuMap.get(item.menu_item_id);
        const stationName = menuItem ? menuItem.station : '热厨';
        const stConfig = stationMap.get(stationName) || { capacity: 2.0 };
        const capacity = stConfig.capacity || 1.0;
        const baseMin = menuItem ? menuItem.base_minutes : 10;
        
        // 该项菜品的标准制作耗时(毫秒)
        const itemDuration = baseMin * busyFactor * 60 * 1000 * item.quantity;
        // 考虑并行能力之后的排队占用长度
        const effectiveDuration = itemDuration / capacity;

        if (item.status === 'cooking') {
          // 该菜品已经在制作中。它从开始制作的时间（如果有，否则用订单开始时间）开始占用工位
          const itemStartTime = item.started_at ? new Date(item.started_at).getTime() : orderStartTime;
          const estFinish = itemStartTime + effectiveDuration;
          
          // 如果算出的预计完成时间已经过了，但还没点完成，则给一个 1 分钟的最小剩余时间
          const finalFinish = Math.max(estFinish, currentTimeMs + 1 * 60 * 1000);
          itemFinishTimes[`${order.id}_${item.id}`] = finalFinish;
          
          // 更新该工位的空闲时刻：当前菜品占用到 finalFinish
          stationFreeTime[stationName] = Math.max(stationFreeTime[stationName] || currentTimeMs, finalFinish);
        }
      });
    });

    // 2. 第二轮遍历：处理所有待制作的菜品（包括制作中订单里还没开始制作的菜品，以及整个处于 pending 状态的订单）
    // 严格按时间顺序排队
    activeOrders.forEach(order => {
      const orderItems = order.items || [];
      const createdTime = new Date(order.created_at).getTime();
      const orderStartTime = order.started_at ? new Date(order.started_at).getTime() : createdTime;

      orderItems.forEach(item => {
        if (!needsKitchenWork(item) || item.status === 'cooking') {
          // 已经在第一轮处理过了
          return;
        }

        const menuItem = menuMap.get(item.menu_item_id);
        const stationName = menuItem ? menuItem.station : '热厨';
        const stConfig = stationMap.get(stationName) || { capacity: 2.0 };
        const capacity = stConfig.capacity || 1.0;
        const baseMin = menuItem ? menuItem.base_minutes : 10;
        
        const itemDuration = baseMin * busyFactor * 60 * 1000 * item.quantity;
        const effectiveDuration = itemDuration / capacity;

        // 该工位当前最早可用时刻
        const currentFreeTime = stationFreeTime[stationName] || scheduleStartMs;
        // 该菜品的预计开始时间：不能早于工位可用时刻，也不能早于订单可制作时刻（若是 pending 订单，则是当前时间或下单时间；若是 cooking 订单，则是订单开始时间）
        const estStart = Math.max(currentFreeTime, order.status === 'pending' ? createdTime : orderStartTime);
        const estFinish = estStart + effectiveDuration;

        itemFinishTimes[`${order.id}_${item.id}`] = estFinish;
        // 更新工位空闲时刻
        stationFreeTime[stationName] = estFinish;
      });
    });

    // 3. 计算每个订单的整单 ETA
    const updatedOrders = orders.map(order => {
      if (order.status === 'served' || order.status === 'cancelled') {
        return order;
      }

      const orderItems = order.items || [];
      const unfinishedItems = orderItems.filter(needsKitchenWork);

      if (unfinishedItems.length === 0) {
        return {
          ...order,
          estimated_finish_at: new Date(currentTimeMs).toISOString()
        };
      }

      // 获取该订单所有未完成菜品的预计完成时间
      const finishTimes = unfinishedItems.map(item => {
        return itemFinishTimes[`${order.id}_${item.id}`] || (currentTimeMs + 10 * 60 * 1000);
      });

      // 整单预计完成时刻 = max(单品预计完成时间) + 出餐缓冲
      const maxItemFinish = Math.max(...finishTimes);
      const estFinishTime = maxItemFinish + bufferMs;

      return {
        ...order,
        estimated_finish_at: new Date(estFinishTime).toISOString()
      };
    });

    return updatedOrders;
  }
}
