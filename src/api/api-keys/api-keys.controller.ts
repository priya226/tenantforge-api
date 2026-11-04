import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import {
  CurrentUser,
  type CurrentUserInfo,
} from '../auth/current-user.decorator.js';
import { Roles } from '../auth/roles.decorator.js';
import {
  type ApiKeyView,
  type CreatedApiKey,
  FeatureFlagFacade,
} from '../feature-flag.facade.js';
import { CreateApiKeyDto } from './dto/create-api-key.dto.js';

@Roles('COMPANY_ADMIN')
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly facade: FeatureFlagFacade) {}

  @Post()
  create(
    @CurrentUser() me: CurrentUserInfo,
    @Body() dto: CreateApiKeyDto,
  ): Promise<CreatedApiKey> {
    return this.facade.createApiKey(me, dto.name);
  }

  @Get()
  list(@CurrentUser() me: CurrentUserInfo): Promise<ApiKeyView[]> {
    return this.facade.listApiKeys(me);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(
    @CurrentUser() me: CurrentUserInfo,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.facade.revokeApiKey(me, id);
  }
}
