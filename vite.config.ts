import { defineConfig } from 'vitest/config';

export default defineConfig({
  // relative base: works at username.github.io/<any-repo-name>/
  base: './',
  // three.js alone is ~500 kB minified; debug tools are split out via dynamic import
  build: { chunkSizeWarningLimit: 800 },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // coverage instrumentation makes the sim-heavy tests (autopilot laps, route balancing) ~5x slower,
    // and CI runners are slower again: 5 s (the default) is too tight for them
    testTimeout: 15_000,
    // npm run coverage. Unit tests cover the logic; three.js, DOM and audio glue is left to e2e.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary', 'json-summary', 'html'],
      // a floor just under today's numbers, so coverage can't drop unnoticed; raise it as tests land
      thresholds: { lines: 60.5, statements: 60.5, branches: 57.5, functions: 56.5 },
    },
  },
});
