import { MigrationInterface, QueryRunner } from 'typeorm';

/** New deliveries are called DEL-00019 instead of SHP-00019. The count goes on, and deliveries that exist keep the number people know. */
export class DeliveryNumbers1798315200000 implements MigrationInterface {
  name = 'DeliveryNumbers1798315200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "tenant_sequences" SET "prefix" = 'DEL' WHERE "prefix" = 'SHP'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "tenant_sequences" SET "prefix" = 'SHP' WHERE "prefix" = 'DEL'`);
  }
}
