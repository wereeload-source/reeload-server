import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { BEFORE_PASSWORD_CHANGE } from './decorators.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

/** A request from a signed-in person, on a route with or without the marker. */
function request(mustChangePassword: boolean, allowed: boolean) {
  const handler = () => undefined;
  if (allowed) Reflect.defineMetadata(BEFORE_PASSWORD_CHANGE, true, handler);
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({ user: { mustChangePassword } }),
    }),
  } as unknown as ExecutionContext;
}

describe('a password somebody else chose', () => {
  const guard = new JwtAuthGuard(new Reflector());
  beforeEach(() => {
    vi.spyOn(
      AuthGuard('jwt').prototype as { canActivate: () => boolean },
      'canActivate',
    ).mockReturnValue(true);
  });

  it('blocks everything but choosing a new one', async () => {
    await expect(guard.canActivate(request(true, false))).rejects.toThrow(
      'Choose your own password first',
    );
    await expect(guard.canActivate(request(true, true))).resolves.toBe(true);
  });

  it('changes nothing once they have their own', async () => {
    await expect(guard.canActivate(request(false, false))).resolves.toBe(true);
  });
});
