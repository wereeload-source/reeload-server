import {
  applyDecorators,
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import type { AuthUser } from '../common/types.js';

export const IS_PUBLIC = 'reeload:public';

/**
 * The route needs no sign-in (login, refresh, logout, password reset, health, client download links).
 * It also satisfies the permissions guard, which refuses any route that declares no check.
 */
export const Public = () =>
  applyDecorators(SetMetadata(IS_PUBLIC, true), Can.Anyone());

export const BEFORE_PASSWORD_CHANGE = 'reeload:before-password-change';

/** Still allowed while the person has to choose their own password: reading who they are, and changing it. */
export const BeforePasswordChange = () =>
  SetMetadata(BEFORE_PASSWORD_CHANGE, true);

/** The signed-in user that the JWT strategy loaded from the database for this request. */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => {
    return ctx.switchToHttp().getRequest<{ user: AuthUser }>().user;
  },
);
