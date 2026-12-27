import { defineConfig } from 'vitest/config';

// Unit tests of the scanner's logic. The core/ tests run with node --test (see package.json).
export default defineConfig({ test: { include: ['src/scan/**/*.test.ts'], environment: 'node' } });
