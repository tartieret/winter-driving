import { defineConfig, loadEnv } from 'vite';

// Each worktree gets its own ports from a git-ignored .env written by scripts/worktree-env.sh
// (docs/workflow.md, section 5). strictPort makes a busy port fail instead of silently serving
// another checkout on the next free port.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number(env.VITE_PORT ?? 5173);
  const previewPort = Number(env.PREVIEW_PORT ?? 4173);
  return {
    base: './',
    server: { port, strictPort: true },
    preview: { port: previewPort, strictPort: true },
    build: { target: 'es2022', sourcemap: false },
    worker: { format: 'es' },
  };
});
