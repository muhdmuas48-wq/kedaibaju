import { expireInventoryAndOrders } from './services/inventory.js';
import { admitWaitingRoom } from './services/waitingRoom.js';
import { query } from './db.js';

export function startJobs() {
  const timers = [];
  const run = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      console.error(`[job:${name}]`, error.message);
    }
  };

  timers.push(setInterval(() => run('waiting-room', admitWaitingRoom), 2_000));
  timers.push(setInterval(() => run('inventory-expiry', expireInventoryAndOrders), 30_000));
  timers.push(
    setInterval(
      () => run('session-cleanup', async () => {
        await query('DELETE FROM admin_sessions WHERE expires_at < now()');
      }),
      10 * 60_000
    )
  );

  timers.forEach((timer) => timer.unref?.());
  console.log('[jobs] waiting room, inventory expiry, and session cleanup started');

  return () => timers.forEach((timer) => clearInterval(timer));
}