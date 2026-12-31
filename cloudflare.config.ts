import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  accountId: 'a08ced4c0e5725c4db4ca7c7d8a8ae73',
  worker: {
    name: 'networth',
    entrypoint: './src/worker.js',
    compatibilityDate: '2026-12-17',
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: true },
    observability: {
      enabled: false,
      headSamplingRate: 1,
      redactQueryString: false,
      logs: { enabled: true, headSamplingRate: 1, persist: true, invocationLogs: true },
      traces: { enabled: false, headSamplingRate: 1, persist: true },
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: '4eaf31ae-6e67-4bca-a57c-d034588ea6d5' }),
    },
  },
});
