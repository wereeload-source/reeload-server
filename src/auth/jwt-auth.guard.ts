import {
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import type { AuthUser } from '../common/types.js';
import { BEFORE_PASSWORD_CHANGE, IS_PUBLIC } from './decorators.js';

/** AuthGuard('jwt') on every route, except those marked @Public(). */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  override async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const marked = (key: string) =>
      this.reflector.getAllAndOverride<boolean>(key, [
        ctx.getHandler(),
        ctx.getClass(),
      ]);
    if (marked(IS_PUBLIC)) return true;
    await super.canActivate(ctx);
    const { user } = ctx.switchToHttp().getRequest<{ user: AuthUser }>();
    if (user.mustChangePassword && !marked(BEFORE_PASSWORD_CHANGE))
      throw new ForbiddenException('Choose your own password first');
    return true;
  }

  override handleRequest<T>(err: unknown, user: T): T {
    if (err || !user) throw new UnauthorizedException('Please sign in again');
    return user;
  }
}
