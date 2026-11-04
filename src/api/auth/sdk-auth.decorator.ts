import {
  applyDecorators,
  createParamDecorator,
  type ExecutionContext,
  UseGuards,
} from '@nestjs/common';

import type { ApiKeyClient } from '../feature-flag.facade.js';
import { ApiKeyGuard, type SdkRequest } from './api-key.guard.js';
import { Public } from './public.decorator.js';

/** Route is for SDKs: no login token, an X-Api-Key instead. */
export const SdkAuth = () => applyDecorators(Public(), UseGuards(ApiKeyGuard));

/** The app calling an @SdkAuth() route. */
export const SdkClient = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ApiKeyClient =>
    ctx.switchToHttp().getRequest<SdkRequest>().sdkClient!,
);
