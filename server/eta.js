/**
 * ETA engine based on the KDS dish ETA calculation specification.
 *
 * Model:
 * - All kitchen staff are generalists.
 * - Total virtual work slots = worker_count * multitasking_factor.
 * - More staff can introduce physical-space/device contention, represented by
 *   an efficiency factor: W<=2: 1.0, W<=4: 1.1, W=5: 1.2.
 * - Waffle maker is an exclusive machine lock. A waffle needs a short cook
 *   interaction and a longer machine lock.
 */

const minuteMs = 60 * 1000;

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function getEtaConfig(config = {}) {
  const workerCount = Math.round(clampNumber(config.worker_count, 1, 5, 2));
  const multitaskingFactor = clampNumber(config.multitasking_factor, 1, 5, 2);
  const bufferMinutes = clampNumber(config.buffer_minutes, 0, 30, 1.5);
  const waffleWorkerMinutes = clampNumber(config.waffle_worker_minutes, 0, 10, 1);
  const waffleMachineMinutes = clampNumber(config.waffle_machine_minutes, 1, 30, 5);

  return {
    workerCount,
    multitaskingFactor,
    bufferMinutes,
    waffleWorkerMinutes,
    waffleMachineMinutes
  };
}

function getEfficiencyFactor(workerCount) {
  if (workerCount <= 2) return 1.0;
  if (workerCount <= 4) return 1.1;
  return 1.2;
}

function isWaffleTask(menuItem, item) {
  const text = `${menuItem?.name || ''} ${menuItem?.category || ''} ${menuItem?.station || ''} ${item?.name || ''} ${item?.station || ''}`;
  return /华夫|waffle/i.test(text);
}

function needsKitchenWork(item) {
  return item.status === 'pending' || item.status === 'cooking';
}

function getMinSlot(slotTimes) {
  const minTime = Math.min(...slotTimes);
  return { index: slotTimes.indexOf(minTime), time: minTime };
}

function scheduleStandardTask(slotTimes, durationMinutes) {
  const slot = getMinSlot(slotTimes);
  const eta = slot.time + durationMinutes;
  slotTimes[slot.index] = eta;
  return eta;
}

function scheduleWaffleTask(slotTimes, waffleFreeTime, workerMinutes, machineMinutes) {
  const slot = getMinSlot(slotTimes);
  const start = Math.max(slot.time, waffleFreeTime);
  const eta = start + machineMinutes;
  slotTimes[slot.index] = start + workerMinutes;
  return { eta, waffleFreeTime: eta };
}

function scheduleExistingStandardTask(slotTimes, remainingMinutes) {
  const slot = getMinSlot(slotTimes);
  slotTimes[slot.index] = Math.max(slotTimes[slot.index], remainingMinutes);
  return remainingMinutes;
}

function scheduleExistingWaffleTask(slotTimes, waffleFreeTime, remainingMachineMinutes, remainingWorkerMinutes) {
  const slot = getMinSlot(slotTimes);
  slotTimes[slot.index] = Math.max(slotTimes[slot.index], remainingWorkerMinutes);
  return {
    eta: remainingMachineMinutes,
    waffleFreeTime: Math.max(waffleFreeTime, remainingMachineMinutes)
  };
}

export function calculateETA(orders, menu, stations, config, currentTimeMs = Date.now()) {
  const etaConfig = getEtaConfig(config);
  const efficiencyFactor = getEfficiencyFactor(etaConfig.workerCount);
  const totalSlots = Math.max(1, Math.round(etaConfig.workerCount * etaConfig.multitaskingFactor));
  const slotTimes = new Array(totalSlots).fill(0);
  const menuMap = new Map(menu.map(item => [item.id, item]));
  const itemEtaMap = {};
  let waffleFreeTime = 0;

  const activeOrders = orders
    .filter(order => order.status !== 'served' && order.status !== 'cancelled')
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  function getItemDuration(item) {
    const menuItem = menuMap.get(item.menu_item_id);
    const baseMinutes = Number(menuItem?.base_minutes || item.estimated_minutes || 10);
    return Math.max(0.1, baseMinutes * efficiencyFactor);
  }

  function setItemEta(order, item, etaMinutes) {
    itemEtaMap[`${order.id}_${item.id}`] = etaMinutes;
  }

  // Running items have already occupied staff/machine capacity. Seed the
  // virtual slot pool with their remaining occupation before queueing pending
  // work, so new work waits behind real in-progress work.
  activeOrders.forEach(order => {
    (order.items || [])
      .filter(item => item.status === 'cooking')
      .sort((a, b) => new Date(a.started_at || order.started_at || order.created_at).getTime() - new Date(b.started_at || order.started_at || order.created_at).getTime())
      .forEach(item => {
        const menuItem = menuMap.get(item.menu_item_id);
        const startedAt = new Date(item.started_at || order.started_at || order.created_at).getTime();
        const elapsedMinutes = Number.isNaN(startedAt) ? 0 : Math.max(0, (currentTimeMs - startedAt) / minuteMs);

        if (isWaffleTask(menuItem, item)) {
          const remainingMachine = Math.max(1, etaConfig.waffleMachineMinutes - elapsedMinutes);
          const remainingWorker = Math.max(0, etaConfig.waffleWorkerMinutes - elapsedMinutes);
          const result = scheduleExistingWaffleTask(slotTimes, waffleFreeTime, remainingMachine, remainingWorker);
          waffleFreeTime = result.waffleFreeTime;
          setItemEta(order, item, result.eta);
          return;
        }

        const remaining = Math.max(1, getItemDuration(item) * (Number(item.quantity) || 1) - elapsedMinutes);
        setItemEta(order, item, scheduleExistingStandardTask(slotTimes, remaining));
      });
  });

  // Queue all pending items by order time. Quantity is expanded into atomic
  // tasks so multiple portions can use available virtual slots independently.
  activeOrders.forEach(order => {
    (order.items || []).forEach(item => {
      if (item.status !== 'pending') return;
      const menuItem = menuMap.get(item.menu_item_id);
      const quantity = Math.max(1, Number(item.quantity) || 1);
      let latestEta = 0;

      for (let i = 0; i < quantity; i += 1) {
        if (isWaffleTask(menuItem, item)) {
          const result = scheduleWaffleTask(
            slotTimes,
            waffleFreeTime,
            etaConfig.waffleWorkerMinutes,
            etaConfig.waffleMachineMinutes
          );
          waffleFreeTime = result.waffleFreeTime;
          latestEta = Math.max(latestEta, result.eta);
        } else {
          latestEta = Math.max(latestEta, scheduleStandardTask(slotTimes, getItemDuration(item)));
        }
      }

      setItemEta(order, item, latestEta);
    });
  });

  return orders.map(order => {
    if (order.status === 'served' || order.status === 'cancelled') return order;

    const unfinishedItems = (order.items || []).filter(needsKitchenWork);
    if (unfinishedItems.length === 0) {
      return {
        ...order,
        estimated_finish_at: new Date(currentTimeMs).toISOString()
      };
    }

    const latestItemEta = Math.max(
      ...unfinishedItems.map(item => itemEtaMap[`${order.id}_${item.id}`] ?? 10)
    );
    const estimatedMinutes = latestItemEta + etaConfig.bufferMinutes;

    return {
      ...order,
      estimated_finish_at: new Date(currentTimeMs + estimatedMinutes * minuteMs).toISOString()
    };
  });
}
