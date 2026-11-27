module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testRegex: '.*\\.spec\\.ts$',
  moduleFileExtensions: ['js', 'json', 'ts'],
  moduleNameMapper: {
    '^@twohearts/config$': '<rootDir>/../../packages/config/src/index.ts',
    '^@twohearts/contracts$': '<rootDir>/../../packages/contracts/src/index.ts',
  },
};
