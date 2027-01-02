import { MigrationInterface, QueryRunner } from "typeorm";

export class GoingThere1798887507394 implements MigrationInterface {
    name = 'GoingThere1798887507394'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "shipments" ADD "going_there_at" TIMESTAMP WITH TIME ZONE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "shipments" DROP COLUMN "going_there_at"`);
    }

}
