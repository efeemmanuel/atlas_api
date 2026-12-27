import { MigrationInterface, QueryRunner } from "typeorm";

export class FasterDeliveries1798361783205 implements MigrationInterface {
    name = 'FasterDeliveries1798361783205'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE INDEX "IDX_f6c9c26bb57baa4105691fff72" ON "shipments" ("tenant_id", "updated_at") `);
        await queryRunner.query(`CREATE INDEX "IDX_000bb22dee8b53fc01f5897e6e" ON "shipments" ("tenant_id", "delivered_at") `);
        await queryRunner.query(`CREATE INDEX "IDX_b1d6fb23d6e4614d3b4c1115f2" ON "shipments" ("tenant_id", "created_at") `);
        await queryRunner.query(`CREATE INDEX "IDX_3273d2253c9dc1f6e58cbfa926" ON "shipments" ("tenant_id", "status") `);
        await queryRunner.query(`CREATE INDEX "IDX_f84a87a8fd078b310de7b0b84f" ON "customer_messages" ("shipment_id") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_f84a87a8fd078b310de7b0b84f"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_3273d2253c9dc1f6e58cbfa926"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_b1d6fb23d6e4614d3b4c1115f2"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_000bb22dee8b53fc01f5897e6e"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_f6c9c26bb57baa4105691fff72"`);
    }

}
