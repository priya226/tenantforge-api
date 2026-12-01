import { Column, Entity } from 'typeorm';

import { BaseEntity } from '../common/base.entity.js';

@Entity('flag_assignment')
export class FlagAssignment extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId!: string;

  @Column({ name: 'flag_id', type: 'uuid' })
  flagId!: string;

  @Column({ type: 'varchar', length: 265 })
  pool!: string;

  @Column({ name: 'user_key', type: 'varchar', length: 200 })
  userKey!: string;
}
