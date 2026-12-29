import { MigrationInterface, QueryRunner } from "typeorm";

export class FormFields1798531226606 implements MigrationInterface {
    name = 'FormFields1798531226606'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "form_rules" ("kind" character varying(10) NOT NULL, "fields" jsonb NOT NULL DEFAULT '{}', "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b098b6c266eb97617caabb84e99" PRIMARY KEY ("kind"))`);
        await queryRunner.query(`DROP INDEX "public"."IDX_98e28cc193706fb662080b069e"`);
        await queryRunner.query(`ALTER TABLE "drivers" ALTER COLUMN "licence_number" DROP NOT NULL`);
        await queryRunner.query(`ALTER TABLE "drivers" ALTER COLUMN "licence_expires_at" DROP NOT NULL`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_98e28cc193706fb662080b069e" ON "drivers" ("tenant_id", "licence_number") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_98e28cc193706fb662080b069e"`);
        await queryRunner.query(`ALTER TABLE "drivers" ALTER COLUMN "licence_expires_at" SET NOT NULL`);
        await queryRunner.query(`ALTER TABLE "drivers" ALTER COLUMN "licence_number" SET NOT NULL`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_98e28cc193706fb662080b069e" ON "drivers" ("tenant_id", "licence_number") `);
        await queryRunner.query(`DROP TABLE "form_rules"`);
    }

}
