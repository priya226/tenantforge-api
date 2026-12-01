import { Type } from 'class-transformer';
import {
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateBy,
  type ValidationOptions,
  ValidateNested,
} from 'class-validator';

import { FLAG_KEY_PATTERN } from '../../../flags/flag-key.js';

export const MAX_ATTRIBUTES = 50;

/** Checks that the value is a plain object of at most maxKeys string values. */
function IsStringMap(maxKeys: number, options?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isStringMap',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value) &&
          Object.keys(value).length <= maxKeys &&
          Object.values(value).every((v) => typeof v === 'string'),
        defaultMessage: () =>
          `$property must be an object of at most ${maxKeys} string values`,
      },
    },
    options,
  );
}

export class EvalUserDto {
  @IsString()
  @Length(1, 200)
  id!: string;

  @IsOptional()
  @IsStringMap(MAX_ATTRIBUTES)
  attributes: Record<string, string> = {};
}

export class EvaluateFlagDto {
  @Matches(FLAG_KEY_PATTERN, { message: 'Invalid flag key' })
  flagKey!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => EvalUserDto)
  user!: EvalUserDto;
}
