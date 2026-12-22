const sharedMapper = {
  '^@retake/contracts$': '<rootDir>/packages/contracts/src/index.ts',
  '^@retake/domain$': '<rootDir>/packages/domain/src/index.ts',
  '^@retake/api/(.*)$': '<rootDir>/apps/api/src/$1',
  '^@retake/worker/(.*)$': '<rootDir>/apps/worker/src/$1',
  '^@/(.*)$': '<rootDir>/apps/web/src/$1',
};

/** @type {import('jest').Config} */
module.exports = {
  projects: [
    {
      displayName: 'unit',
      testEnvironment: 'node',
      roots: ['<rootDir>/tests/unit'],
      testMatch: ['**/*.test.ts'],
      transform: {
        '^.+\\.tsx?$': [
          'ts-jest',
          {
            tsconfig: '<rootDir>/tsconfig.jest.json',
          },
        ],
      },
      moduleNameMapper: sharedMapper,
    },
    {
      displayName: 'integration',
      testEnvironment: 'node',
      roots: ['<rootDir>/tests/integration'],
      testMatch: ['**/*.test.ts'],
      transform: {
        '^.+\\.tsx?$': [
          'ts-jest',
          {
            tsconfig: '<rootDir>/tsconfig.jest.json',
          },
        ],
      },
      moduleNameMapper: sharedMapper,
    },
    {
      displayName: 'web',
      testEnvironment: 'jsdom',
      roots: ['<rootDir>/tests/web'],
      testMatch: ['**/*.test.tsx'],
      setupFilesAfterEnv: ['<rootDir>/tests/web/setup.ts'],
      transform: {
        '^.+\\.tsx?$': [
          'ts-jest',
          {
            tsconfig: '<rootDir>/tsconfig.jest.web.json',
          },
        ],
      },
      moduleNameMapper: {
        ...sharedMapper,
        '\\.(css|less|scss|sass)$': 'identity-obj-proxy',
      },
    },
  ],
};
