/**
 * Development check of the physics worker in a real browser, at `/?worker` (optionally
 * `&seconds=N`, default 10): starts the worker, loads a free-drive version of the tiny test
 * scenario, starts a run, sends a neutral input every animation frame, and measures the physics
 * steps per second of wall time from the snapshots it receives, after one second of warm-up.
 *
 * The result goes on `#app` as `data-worker` (`starting`, `measuring`, `done` or `error`),
 * `data-worker-rate` (steps per second) and `data-worker-slow` (whether the worker reported
 * running slow), for the Playwright test (tests/e2e/worker.spec.ts). Developer-facing only: the app
 * shell (#31) is what drivers see.
 */

import { tinyScenario } from '../scenarios/examples/tiny';
import type { Scenario } from '../scenarios/types';
import { isWorkerToMainMessage, PROTOCOL_VERSION, type MainToWorkerMessage } from './protocol';

/** Wall time before the measurement starts, ms (Rapier and the first frames settle). */
const WARM_UP_MS = 1000;

/** The tiny scenario as a free drive: no time limit, no end condition, so the run goes on. */
export function rateCheckScenario(): Scenario {
  const scenario = structuredClone(tinyScenario);
  scenario.id = 'tiny-free';
  scenario.kind = 'freeDrive';
  scenario.scoring = null;
  scenario.run = { timeLimit: null, endConditions: [] };
  return scenario;
}

export function startWorkerRateCheck(app: HTMLElement, search: string): void {
  const requested = Number(new URLSearchParams(search).get('seconds') ?? 10);
  const seconds = Number.isFinite(requested) ? Math.min(120, Math.max(1, requested)) : 10;
  const label = document.createElement('p');
  label.className = 'worker-check';
  app.append(label);
  const show = (status: string, text: string) => {
    app.dataset['worker'] = status;
    label.textContent = text;
  };
  show('starting', 'Physics worker: starting');

  const worker = new Worker(new URL('./physics.worker.ts', import.meta.url), { type: 'module' });
  const send = (message: MainToWorkerMessage) => worker.postMessage(message);
  const runId = 1;
  let startedAt: number | null = null;
  let first: { time: number; step: number } | null = null;
  let slow = false;
  let frame = 0;

  const stop = () => {
    cancelAnimationFrame(frame);
    worker.terminate();
  };
  const fail = (text: string) => {
    stop();
    show('error', `Physics worker: ${text}`);
    console.error(`Physics worker check: ${text}`);
  };
  const sendInput = () => {
    send({
      type: 'input',
      v: PROTOCOL_VERSION,
      input: {
        steer: 0,
        throttle: 0,
        brake: 0,
        handbrake: false,
        aids: { abs: true, tcs: true, esc: true },
      },
      sampledAtMs: performance.now(),
    });
    frame = requestAnimationFrame(sendInput);
  };

  worker.onerror = (event) => fail(event.message || 'failed to start');
  worker.onmessage = (event: MessageEvent<unknown>) => {
    const message = event.data;
    const now = performance.now();
    if (!isWorkerToMainMessage(message)) {
      fail('unexpected message');
      return;
    }
    switch (message.type) {
      case 'ready':
        send({ type: 'loadScenario', v: PROTOCOL_VERSION, scenario: rateCheckScenario(), runId });
        return;
      case 'error':
        fail(`${message.code}: ${message.message}`);
        return;
      case 'runningSlow':
        slow ||= message.slow;
        return;
      case 'snapshot':
        if (startedAt === null) {
          startedAt = now;
          send({ type: 'start', v: PROTOCOL_VERSION });
          sendInput();
          show('measuring', `Physics worker: measuring for ${seconds} s`);
          return;
        }
        if (now - startedAt < WARM_UP_MS) return;
        if (first === null) {
          first = { time: now, step: message.step };
          return;
        }
        if (now - first.time >= seconds * 1000) {
          const rate = ((message.step - first.step) * 1000) / (now - first.time);
          stop();
          app.dataset['workerRate'] = rate.toFixed(1);
          app.dataset['workerSlow'] = String(slow);
          show(
            'done',
            `Physics worker: ${rate.toFixed(1)} steps per second over ${seconds} s` +
              (slow ? ', reported running slow' : ', never running slow'),
          );
        }
        return;
      default:
        return;
    }
  };
  send({ type: 'init', v: PROTOCOL_VERSION, timeOriginMs: performance.timeOrigin });
}
