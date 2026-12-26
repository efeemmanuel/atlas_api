import { MigrationInterface, QueryRunner } from "typeorm";

export class BusinessLogos1798312223930 implements MigrationInterface {
    name = 'BusinessLogos1798312223930'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "business_logos" ("tenant_id" uuid NOT NULL, "image" bytea NOT NULL, "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_24117375e93d3232f49465fbb56" PRIMARY KEY ("tenant_id"))`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "business_logos"`);
    }

}
