import { swaggerEnabled } from './swagger.js';

describe('swaggerEnabled', () => {
  it('is on in development and test by default', () => {
    expect(
      swaggerEnabled({ NODE_ENV: 'development', SWAGGER_ENABLED: undefined }),
    ).toBe(true);
    expect(
      swaggerEnabled({ NODE_ENV: 'test', SWAGGER_ENABLED: undefined }),
    ).toBe(true);
  });

  it('is off in production by default', () => {
    expect(
      swaggerEnabled({ NODE_ENV: 'production', SWAGGER_ENABLED: undefined }),
    ).toBe(false);
  });

  it('follows SWAGGER_ENABLED when it is set', () => {
    expect(
      swaggerEnabled({ NODE_ENV: 'production', SWAGGER_ENABLED: true }),
    ).toBe(true);
    expect(
      swaggerEnabled({ NODE_ENV: 'development', SWAGGER_ENABLED: false }),
    ).toBe(false);
  });
});
