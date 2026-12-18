# MVP report

The report of the MVP (`docs/goals/mvp.md`, section 8). Sections are added as the work they cover
merges; the full report is completed before the PR into `main`.

## Performance

Budgets from `docs/spec.md`, section 10: 60 fps and under 12 ms of main-thread work per frame on
the reference laptop, medium preset, mountain highway; physics in real time at 1000 Hz with under
10 % of a core; under 10 MB compressed for the first drill.

**Reference laptop:** proposed in `docs/owner-review.md`, R50 (a 2021 laptop with an Intel Core
i5-1135G7 and Iris Xe graphics, 8 GB dual-channel, 1920x1080). **Not measured yet:** the frame rate
and main-thread figures below come from a cloud machine with no GPU. The reference-laptop run is
the issue #53 entry of `docs/release-qa.md`; its results go in the table at the end of this
section.

### Where the figures below come from

A cloud container with 4 CPU cores and no GPU, Node 22 (the V8 engine Chrome uses) for the physics,
headless Chromium for the browser figures. Headless Chromium draws WebGL with SwiftShader, which
runs the GPU's work on the same 4 CPU cores. So:

- the **frame rate** here (5 to 12 fps) says nothing about a laptop GPU;
- the **main-thread time** is the CPU time of the frame callback, measured with `performance.now()`
  around it (state sampling, scene update, HUD, the `renderer.render` call). The `render` call's
  share is shown apart: with SwiftShader it includes waiting for a GPU process that competes for the
  same cores, so it is far above what a laptop with a real GPU spends there. The rest of the frame
  callback is what compares across machines.
- Work outside the frame callback (input timer, worker messages, layout and paint, garbage
  collection) is not in the readout; the release QA steps measure it with the DevTools
  performance panel.

### Download (measured, passes)

`npm run size` after `npm run build` (`scripts/download-size.mjs`, also a CI step that fails over
10 MB). It measures the whole build, a superset of what the first drill loads (it also holds the
development views behind URL flags, a few kB).

| Part                                                    | Raw     | Gzip    | Brotli  |
| ------------------------------------------------------- | ------- | ------- | ------- |
| Physics worker, with Rapier's WebAssembly inlined       | 4.44 MB | 1.68 MB | 1.23 MB |
| Three.js chunk                                          | 0.62 MB | 0.16 MB | 0.13 MB |
| App shell, scenarios, UI, CSS, HTML, the rest           | 0.19 MB | 0.07 MB | 0.06 MB |
| **Whole build**                                         | 5.25 MB | 1.91 MB | 1.42 MB |

1.91 MB gzip against a 10 MB budget. Nothing is loaded from a CDN. Rapier ships inside the worker as
base64 (the `rapier3d-compat` package), which costs about a third more than a separate `.wasm`
file; not worth a dependency change at this size. The build's "chunk larger than 500 kB" warning is
the Three.js chunk, which the first drill needs whole, so splitting it would not shorten the first
drill's download.

### Physics (measured on the cloud machine, passes with margin)

`tests/validation/physicsBudget.test.ts`, mean cost of one 1 ms step after a 10 s warm-up, over
30 s of driving, in Node on one core. Two runs, a quiet one and one with other tests in parallel:

| Drive                                                                | Per step     | Share of a core at 1000 Hz | Real-time ratio on one core |
| -------------------------------------------------------------------- | ------------ | -------------------------- | --------------------------- |
| Drive pad through the worker loop (model, aids, Rapier, recorder)     | 20 to 34 µs  | 2.0 to 3.4 %               | 30 to 50 times real time    |
| Mountain highway at 80 km/h (model, aids, Rapier ground, collisions) | 27 to 41 µs  | 2.7 to 4.1 %               | 24 to 38 times real time    |

Budget: 100 µs per step (10 % of a core). In the browser, the real worker keeps 1000 steps per
second of wall time (999.8 over 10 s, `tests/e2e/worker.spec.ts`), never running slow. A 2021 laptop
core is expected to be in the same class as this machine's, so a margin of about 2.4 to 5 times is
expected to hold; the release QA steps check it in the DevTools worker track.

### Main thread (measured on the cloud machine, the laptop check waits)

Medium preset, 1280x720, headless Chromium with SwiftShader, over 120 frames.

| View                                                        | Main thread per frame (mean) | Of which `render` call | Rest of the frame callback | Draw calls | Triangles |
| ----------------------------------------------------------- | ---------------------------- | ---------------------- | -------------------------- | ---------- | --------- |
| App, free drive on the highway, driving (`/?perf`)          | 2.9 to 7.2 ms                | 2.5 to 6.8 ms          | 0.3 to 0.5 ms              | 41 to 196  | 0.40 M    |
| `?scene` view, bridge, chase camera                         | 4.1 to 13.9 ms               | 4.0 to 13.7 ms         | 0.1 to 0.5 ms              | about 445  | 0.42 M    |
| `?scene` view, shaded curve, driver camera                  | 4.2 to 15.3 ms               | 4.0 to 15.2 ms         | 0.1 to 0.2 ms              | about 185  | 0.41 M    |

Ranges are across runs (with and without other tests on the machine). What can be said now:

- The app's own work per frame (state sampling, camera, HUD, prompts) is under 0.5 ms here: small next to the
  12 ms budget, though a slower laptop core will take longer.
- The `render` call is the whole question, and SwiftShader cannot answer it. Two figures to watch on
  the reference laptop: **about 445 draw calls on the bridge** (many separate meshes in view there,
  shadow pass included; not yet broken down) and **about 0.4 million triangles** in every view. If the laptop misses 60 fps, these are the
  first things to break down and reduce (for example by merging or instancing repeated meshes, or
  a coarser terrain far from the road); the Low preset tells whether the GPU or the main thread is the limit.

### Reference laptop results (to fill in)

| Place on the highway (medium, 1920x1080)   | fps | Main thread mean | 95th percentile | Draw calls | Worker busy share |
| ------------------------------------------ | --- | ---------------- | --------------- | ---------- | ----------------- |
| Straight at the start                      |     |                  |                 |            |                   |
| Bridge                                     |     |                  |                 |            |                   |
| Shaded curve                               |     |                  |                 |            |                   |

Machine, Windows scaling, browser version, date:
