import assert from 'node:assert/strict';
import { calculateETA } from '../server/eta.js';

const now = Date.parse('2026-06-06T12:00:00.000Z');
const menu = [
  { id: 'short', name: 'Short dish', station: 'Hot', base_minutes: 5 },
  { id: 'long', name: 'Long dish', station: 'Hot', base_minutes: 60 }
];
const stations = [{ id: 'hot', name: 'Hot', capacity: 1 }];
const baseConfig = {
  busy_mode: 'normal',
  busy_factors: { normal: 1 },
  parallel_coefs: { normal: 0.3 },
  buffer_minutes: 0
};

function orderWithItems(items) {
  return {
    id: '1001',
    table_no: 'A01',
    people_count: 2,
    created_at: '2026-06-06T11:55:00.000Z',
    started_at: '2026-06-06T11:56:00.000Z',
    actual_finish_at: null,
    status: 'part_finished',
    priority: 'normal',
    items
  };
}

function finishTimeMinutes(order) {
  return (Date.parse(order.estimated_finish_at) - now) / 60000;
}

function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

run('station queue ignores served items when estimating remaining work', () => {
  const [updated] = calculateETA(
    [
      orderWithItems([
        {
          id: 'served-long',
          menu_item_id: 'long',
          name: 'Long dish',
          quantity: 1,
          station: 'Hot',
          status: 'served',
          finished_at: '2026-06-06T11:57:00.000Z',
          served_at: '2026-06-06T11:58:00.000Z'
        },
        {
          id: 'pending-short',
          menu_item_id: 'short',
          name: 'Short dish',
          quantity: 1,
          station: 'Hot',
          status: 'pending'
        }
      ])
    ],
    menu,
    stations,
    { ...baseConfig, eta_mode: 'station_queue' },
    now
  );

  assert.equal(finishTimeMinutes(updated), 4);
});

run('station queue ignores abnormal items when estimating remaining work', () => {
  const [updated] = calculateETA(
    [
      orderWithItems([
        {
          id: 'abnormal-long',
          menu_item_id: 'long',
          name: 'Long dish',
          quantity: 1,
          station: 'Hot',
          status: 'abnormal',
          abnormal_reason: 'out of stock'
        },
        {
          id: 'pending-short',
          menu_item_id: 'short',
          name: 'Short dish',
          quantity: 1,
          station: 'Hot',
          status: 'pending'
        }
      ])
    ],
    menu,
    stations,
    { ...baseConfig, eta_mode: 'station_queue' },
    now
  );

  assert.equal(finishTimeMinutes(updated), 4);
});

run('order parallel ignores served and abnormal items when estimating remaining work', () => {
  const [updated] = calculateETA(
    [
      orderWithItems([
        {
          id: 'served-long',
          menu_item_id: 'long',
          name: 'Long dish',
          quantity: 1,
          station: 'Hot',
          status: 'served'
        },
        {
          id: 'abnormal-long',
          menu_item_id: 'long',
          name: 'Long dish',
          quantity: 1,
          station: 'Hot',
          status: 'abnormal'
        },
        {
          id: 'pending-short',
          menu_item_id: 'short',
          name: 'Short dish',
          quantity: 1,
          station: 'Hot',
          status: 'pending'
        }
      ])
    ],
    menu,
    stations,
    { ...baseConfig, eta_mode: 'order_parallel' },
    now
  );

  assert.equal(finishTimeMinutes(updated), 5);
});

run('station queue pushes new orders behind existing active workload', () => {
  const updated = calculateETA(
    [
      {
        id: 'old',
        table_no: 'A01',
        people_count: 2,
        created_at: '2026-06-06T11:50:00.000Z',
        started_at: null,
        actual_finish_at: null,
        status: 'pending',
        priority: 'normal',
        items: [
          {
            id: 'old-long',
            menu_item_id: 'long',
            name: 'Long dish',
            quantity: 1,
            station: 'Hot',
            status: 'pending'
          }
        ]
      },
      {
        id: 'new',
        table_no: 'A02',
        people_count: 2,
        created_at: '2026-06-06T12:00:00.000Z',
        started_at: null,
        actual_finish_at: null,
        status: 'pending',
        priority: 'normal',
        items: [
          {
            id: 'new-short',
            menu_item_id: 'short',
            name: 'Short dish',
            quantity: 1,
            station: 'Hot',
            status: 'pending'
          }
        ]
      }
    ],
    menu,
    stations,
    { ...baseConfig, eta_mode: 'station_queue' },
    now
  );

  assert.equal(finishTimeMinutes(updated[0]), 53);
  assert.equal(finishTimeMinutes(updated[1]), 58);
});
