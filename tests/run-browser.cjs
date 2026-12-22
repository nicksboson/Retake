process.env.REVIEW_E2E = '1';
require('jest').run([
  '--runInBand',
  '--runTestsByPath',
  'tests/integration/stage6-assessment.integration.test.ts',
]);
