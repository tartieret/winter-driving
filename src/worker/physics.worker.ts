/**
 * The physics worker's entry point: wires `PhysicsLoop` (./loop.ts) to `postMessage` and a timer.
 * All the logic lives in the loop, which the tests run without a worker.
 *
 * Start it with `new Worker(new URL('./physics.worker.ts', import.meta.url), { type: 'module' })`.
 */

import { PhysicsLoop } from './loop';

/** Timer interval, ms. Browsers clamp nested timers to about 4 ms; the clock makes up the rest. */
const TICK_INTERVAL_MS = 2;

const scope = self as unknown as DedicatedWorkerGlobalScope;

const loop = new PhysicsLoop({
  now: () => performance.now(),
  timeOrigin: performance.timeOrigin,
  post: (message, transfer) => scope.postMessage(message, transfer),
});

scope.onmessage = (event: MessageEvent<unknown>) => {
  void loop.handle(event.data);
};

function tick(): void {
  loop.tick();
  setTimeout(tick, TICK_INTERVAL_MS);
}
setTimeout(tick, TICK_INTERVAL_MS);
