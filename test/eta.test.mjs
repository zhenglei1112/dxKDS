import assert from 'node:assert/strict';
import { calculateETA } from '../server/eta.js';

const now = Date.parse('2026-06-06T12:00:00.000Z');
const stations = [];

function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

function finishTimeMinutes(order) {
  return Math.round(((Date.parse(order.estimated_finish_at) - now) / 60000) * 10) / 10;
}

function order(id, items, status = 'pending') {
  return {
    id,
    table_no: `T${id}`,
    people_count: 2,
    created_at: '2026-06-06T12:00:00.000Z',
    started_at: null,
    actual_finish_at: null,
    status,
    priority: 'normal',
    items
  };
}

run('spec example: mixed pasta and waffles use virtual slots plus waffle lock', () => {
  const menu = [
    { id: 'pasta', name: '意面', base_minutes: 8, category: '主食', station: '灶台' },
    { id: 'waffle', name: '华夫饼', base_minutes: 6, category: '甜品', station: '华夫饼机' }
  ];
  const config = {
    worker_count: 2,
    multitasking_factor: 2,
    buffer_minutes: 1.5,
    waffle_worker_minutes: 1,
    waffle_machine_minutes: 5
  };

  const updated = calculateETA(
    [
      order('101', [
        { id: '101-pasta', menu_item_id: 'pasta', name: '意面', quantity: 1, status: 'pending' },
        { id: '101-waffle', menu_item_id: 'waffle', name: '华夫饼', quantity: 1, status: 'pending' }
      ]),
      order('102', [
        { id: '102-waffle', menu_item_id: 'waffle', name: '华夫饼', quantity: 1, status: 'pending' }
      ])
    ],
    menu,
    stations,
    config,
    now
  );

  assert.equal(finishTimeMinutes(updated[0]), 9.5);
  assert.equal(finishTimeMinutes(updated[1]), 11.5);
});

run('worker count 5 applies 1.2 efficiency decay', () => {
  const [updated] = calculateETA(
    [
      order('201', [
        { id: '201-dish', menu_item_id: 'dish', name: '普通菜', quantity: 1, status: 'pending' }
      ])
    ],
    [{ id: 'dish', name: '普通菜', base_minutes: 10, category: '热菜', station: '灶台' }],
    stations,
    {
      worker_count: 5,
      multitasking_factor: 2,
      buffer_minutes: 1.5,
      waffle_worker_minutes: 1,
      waffle_machine_minutes: 5
    },
    now
  );

  assert.equal(finishTimeMinutes(updated), 13.5);
});

run('quantity expands into atomic tasks across virtual slots', () => {
  const [updated] = calculateETA(
    [
      order('301', [
        { id: '301-dish', menu_item_id: 'dish', name: '普通菜', quantity: 4, status: 'pending' }
      ])
    ],
    [{ id: 'dish', name: '普通菜', base_minutes: 10, category: '热菜', station: '灶台' }],
    stations,
    {
      worker_count: 2,
      multitasking_factor: 2,
      buffer_minutes: 1.5,
      waffle_worker_minutes: 1,
      waffle_machine_minutes: 5
    },
    now
  );

  assert.equal(finishTimeMinutes(updated), 11.5);
});

run('running items seed slots before pending work', () => {
  const updated = calculateETA(
    [
      {
        ...order('401', [
          {
            id: '401-running',
            menu_item_id: 'long',
            name: '长时菜',
            quantity: 1,
            status: 'cooking',
            started_at: '2026-06-06T11:55:00.000Z'
          }
        ], 'cooking'),
        started_at: '2026-06-06T11:55:00.000Z'
      },
      order('402', [
        { id: '402-short', menu_item_id: 'short', name: '短菜', quantity: 1, status: 'pending' }
      ])
    ],
    [
      { id: 'long', name: '长时菜', base_minutes: 20, category: '热菜', station: '灶台' },
      { id: 'short', name: '短菜', base_minutes: 5, category: '热菜', station: '灶台' }
    ],
    stations,
    {
      worker_count: 1,
      multitasking_factor: 1,
      buffer_minutes: 1.5,
      waffle_worker_minutes: 1,
      waffle_machine_minutes: 5
    },
    now
  );

  assert.equal(finishTimeMinutes(updated[0]), 16.5);
  assert.equal(finishTimeMinutes(updated[1]), 21.5);
});
