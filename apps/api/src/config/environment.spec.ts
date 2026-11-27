import { loadEnvironment } from '@twohearts/config';

describe('loadEnvironment', () => {
  it('uses safe local defaults without requiring credentials', () => {
    expect(loadEnvironment({})).toEqual({
      nodeEnv: 'development',
      port: 3000,
      logLevel: 'info',
      allowedOrigins: ['*'],
    });
  });

  it('parses explicit development settings without exposing secret values', () => {
    expect(
      loadEnvironment({
        NODE_ENV: 'test',
        PORT: '4310',
        LOG_LEVEL: 'debug',
        ALLOWED_ORIGINS: 'http://localhost:8081, http://localhost:19006',
        MONGO_URI: 'mongodb://synthetic.example/twohearts',
      }),
    ).toMatchObject({
      nodeEnv: 'test',
      port: 4310,
      logLevel: 'debug',
      allowedOrigins: ['http://localhost:8081', 'http://localhost:19006'],
      mongoUri: 'mongodb://synthetic.example/twohearts',
    });
  });

  it('rejects an invalid port', () => {
    expect(() => loadEnvironment({ PORT: '0' })).toThrow(
      'PORT must be an integer between 1 and 65535',
    );
  });
});
