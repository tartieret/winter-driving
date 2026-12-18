import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Object3D, type WebGLRenderer } from 'three';
import {
  keepCanvasOpaque,
  requestTreeImages,
  TREE_SNOW_MIP,
  TREE_WORKER_TIMEOUT_MS,
  type TreeWorker,
} from './tree';
import type { TreeImages } from './treeTextures';

/** A stand-in for the textures' images (only their identity matters here). */
function images(tag: number): TreeImages {
  const image = {
    colour: new Uint8Array([tag]),
    snow: new Uint8Array([tag]),
    width: 1,
    height: 1,
  };
  return { branches: image, impostors: image } as unknown as TreeImages;
}

/** A worker that answers only when told to. */
class FakeWorker implements TreeWorker {
  onmessage: TreeWorker['onmessage'] = null;
  onerror: TreeWorker['onerror'] = null;
  posted = 0;
  terminated = 0;
  postMessage(): void {
    this.posted++;
  }
  terminate(): void {
    this.terminated++;
  }
  answer(data: TreeImages): void {
    this.onmessage?.call(this as unknown as Worker, { data } as MessageEvent<TreeImages>);
  }
  fail(): void {
    this.onerror?.call(this as unknown as Worker, new Event('error') as ErrorEvent);
  }
}

describe('requestTreeImages', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('applies the worker answer once and does not paint on the main thread', () => {
    const worker = new FakeWorker();
    const paint = vi.fn(() => images(1));
    const apply = vi.fn();
    requestTreeImages(() => worker, paint, apply);
    expect(worker.posted).toBe(1);
    expect(apply).not.toHaveBeenCalled();
    const answer = images(2);
    worker.answer(answer);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(answer);
    expect(paint).not.toHaveBeenCalled();
    expect(worker.terminated).toBe(1);
    // The timeout no longer fires.
    vi.advanceTimersByTime(2 * TREE_WORKER_TIMEOUT_MS);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('paints on the main thread when the worker loads but never answers', () => {
    const worker = new FakeWorker();
    const painted = images(1);
    const apply = vi.fn();
    requestTreeImages(
      () => worker,
      () => painted,
      apply,
    );
    vi.advanceTimersByTime(TREE_WORKER_TIMEOUT_MS - 1);
    expect(apply).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(painted);
    expect(worker.terminated).toBe(1);
    // A late answer is ignored.
    worker.answer(images(2));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('paints on the main thread when the worker fails or cannot start', () => {
    const worker = new FakeWorker();
    const apply = vi.fn();
    requestTreeImages(
      () => worker,
      () => images(1),
      apply,
    );
    worker.fail();
    expect(apply).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2 * TREE_WORKER_TIMEOUT_MS);
    expect(apply).toHaveBeenCalledTimes(1);

    const thrown = vi.fn();
    requestTreeImages(
      () => {
        throw new Error('blocked');
      },
      () => images(3),
      thrown,
    );
    expect(thrown).toHaveBeenCalledTimes(1);
  });
});

describe('tree snow by mip level', () => {
  it('fades the snow of the impostors out at smaller mip levels than that of the branch cards', () => {
    for (const [fade, gone] of Object.values(TREE_SNOW_MIP)) expect(gone).toBeGreaterThan(fade);
    expect(TREE_SNOW_MIP.impostor[0]).toBeLessThan(TREE_SNOW_MIP.near[0]);
    // A 128 x 256 impostor tile is at about mip 5 once a tree is a few pixels tall: snow gone.
    expect(TREE_SNOW_MIP.impostor[1]).toBeLessThanOrEqual(5);
  });
});

describe('keepCanvasOpaque', () => {
  it('masks the alpha channel while the tree draws and restores it after', () => {
    const masks: boolean[][] = [];
    const cache: boolean[] = [];
    const renderer = {
      state: { buffers: { color: { setMask: (m: boolean) => cache.push(m) } } },
      getContext: () => ({ colorMask: (...m: boolean[]) => masks.push(m) }),
    } as unknown as WebGLRenderer;
    const object = new Object3D();
    keepCanvasOpaque(object);
    const call = (hook: 'onBeforeRender' | 'onAfterRender'): void =>
      (object[hook] as unknown as (r: WebGLRenderer) => void)(renderer);
    call('onBeforeRender');
    // Three.js's cache is told the mask is on first, so its own update cannot undo ours.
    expect(cache).toEqual([true]);
    expect(masks).toEqual([[true, true, true, false]]);
    call('onAfterRender');
    expect(masks.at(-1)).toEqual([true, true, true, true]);
  });
});
