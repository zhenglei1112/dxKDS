import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// 检测是否为打包环境 (pkg 或 SEA)
const isPackaged = !!process.pkg || (process.execPath && !process.execPath.toLowerCase().endsWith('node.exe') && !process.execPath.toLowerCase().endsWith('node'));
// 打包环境下，db.json 放在 exe 同级目录以支持读写
const DB_PATH = isPackaged
  ? path.join(path.dirname(process.execPath), 'db.json')
  : path.join(__dirname, 'db.json');

let dbCache = null;
let writeQueue = Promise.resolve();

async function init() {
  if (!dbCache) {
    try {
      const data = await fs.readFile(DB_PATH, 'utf-8');
      dbCache = JSON.parse(data);
    } catch (err) {
      console.error('Failed to read db file, using empty schema:', err);
      dbCache = { 
        menu: [], 
        kitchen_stations: [], 
        config: {
          worker_count: 2,
          multitasking_factor: 2,
          buffer_minutes: 1.5,
          waffle_worker_minutes: 1,
          waffle_machine_minutes: 5
        }, 
        orders: [] 
      };
    }
  }
}

async function persist() {
  writeQueue = writeQueue.then(async () => {
    try {
      await fs.writeFile(DB_PATH, JSON.stringify(dbCache, null, 2), 'utf-8');
    } catch (err) {
      console.error('Failed to persist db.json:', err);
    }
  });
  return writeQueue;
}

export const db = {
  async getMenu() {
    await init();
    return dbCache.menu || [];
  },
  async saveMenu(menu) {
    await init();
    dbCache.menu = menu;
    await persist();
  },
  async getStations() {
    await init();
    return dbCache.kitchen_stations || [];
  },
  async saveStations(stations) {
    await init();
    dbCache.kitchen_stations = stations;
    await persist();
  },
  async getConfig() {
    await init();
    return dbCache.config || {};
  },
  async saveConfig(config) {
    await init();
    dbCache.config = config;
    await persist();
  },
  async getOrders() {
    await init();
    return dbCache.orders || [];
  },
  async saveOrders(orders) {
    await init();
    dbCache.orders = orders;
    await persist();
  }
};
