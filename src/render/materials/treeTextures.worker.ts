/**
 * Builds the trees' textures (./treeTextures.ts) off the main thread, so a page load does not stall
 * while the needles are painted and the impostors drawn (#108: generated textures stay within the
 * main thread's load budget). It answers one message with the images, their buffers transferred.
 *
 * Started by ./tree.ts with `new Worker(new URL('./treeTextures.worker.ts', import.meta.url),
 * { type: 'module' })`.
 */

import { buildTreeImages, treeImageBuffers } from './treeTextures';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = () => {
  const images = buildTreeImages();
  scope.postMessage(images, treeImageBuffers(images));
};
