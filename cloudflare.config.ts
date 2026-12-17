import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'networth',
    entrypoint: './src/worker.js',
    compatibilityDate: '2026-12-17',
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: true },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: '680b9265-d5dc-4a9e-adf8-00dd9d8b25a2', name: 'portfolio' }),
    },
  },
});
