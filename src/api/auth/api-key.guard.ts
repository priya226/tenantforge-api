import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';

import {
  type ApiKeyClient,
  FeatureFlagFacade,
} from '../feature-flag.facade.js';

export type SdkRequest = Request & { sdkClient?: ApiKeyClient };

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly facade: FeatureFlagFacade) {}

  /** Lets the request through only with a live X-Api-Key (401 otherwise) and attaches its company. */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<SdkRequest>();
    request.sdkClient = await this.facade.authenticateApiKey(
      request.get('x-api-key'),
    );
    return true;
  }
}
