import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { EvaluationService } from './evaluation.service.js';
import { FlagAssignment } from './flag-assignment.entity.js';
import { FlagAssignmentRepository } from './flag-assignment.repository.js';

@Module({
  imports: [TypeOrmModule.forFeature([FlagAssignment])],
  providers: [EvaluationService, FlagAssignmentRepository],
  exports: [EvaluationService],
})
export class EvaluationModule {}
