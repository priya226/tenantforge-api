import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';

import { SdkAuth, SdkClient } from '../auth/sdk-auth.decorator.js';
import {
  type ApiKeyClient,
  FeatureFlagFacade,
  type SdkEvaluation,
  type SdkFlagList,
} from '../feature-flag.facade.js';
import { EvaluateFlagDto } from './dto/evaluate-flag.dto.js';

@SdkAuth()
@Controller('sdk')
export class SdkController {
  constructor(private readonly facade: FeatureFlagFacade) {}

  @Get('flags')
  flags(@SdkClient() client: ApiKeyClient): Promise<SdkFlagList> {
    return this.facade.sdkFlags(client);
  }

  @Post('evaluate')
  @HttpCode(200)
  evaluate(
    @SdkClient() client: ApiKeyClient,
    @Body() body: EvaluateFlagDto,
  ): Promise<SdkEvaluation> {
    return this.facade.sdkEvaluate(client, body.flagKey, body.user);
  }
}
