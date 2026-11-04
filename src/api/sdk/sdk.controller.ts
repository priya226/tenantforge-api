import { Controller, Get } from '@nestjs/common';

import { SdkAuth, SdkClient } from '../auth/sdk-auth.decorator.js';
import {
  type ApiKeyClient,
  FeatureFlagFacade,
  type SdkFlagList,
} from '../feature-flag.facade.js';

@SdkAuth()
@Controller('sdk')
export class SdkController {
  constructor(private readonly facade: FeatureFlagFacade) {}

  @Get('flags')
  flags(@SdkClient() client: ApiKeyClient): Promise<SdkFlagList> {
    return this.facade.sdkFlags(client);
  }
}
