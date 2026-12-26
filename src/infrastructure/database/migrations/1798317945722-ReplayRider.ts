import { MigrationInterface, QueryRunner } from "typeorm";

export class ReplayRider1798317945722 implements MigrationInterface {
    name = 'ReplayRider1798317945722'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "vehicle_trail" ADD "driver_id" uuid`);
        // What was kept before: whoever couldn't deliver it after that had it then, else whoever has it now.
        await queryRunner.query(`UPDATE "vehicle_trail" t SET "driver_id" = coalesce((SELECT f.driver_id FROM failed_visits f WHERE f.tenant_id = t.tenant_id AND f.shipment_id = t.shipment_id AND f.at >= t.seen_at ORDER BY f.at LIMIT 1), s.driver_id)
          FROM shipments s WHERE s.id = t.shipment_id AND s.tenant_id = t.tenant_id`);
        await queryRunner.query(`CREATE INDEX "IDX_33509ca7c1910aba98a202b012" ON "vehicle_trail" ("driver_id", "seen_at") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_33509ca7c1910aba98a202b012"`);
        await queryRunner.query(`ALTER TABLE "vehicle_trail" DROP COLUMN "driver_id"`);
    }

}
