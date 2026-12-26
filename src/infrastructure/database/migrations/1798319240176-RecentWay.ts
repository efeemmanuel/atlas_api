import { MigrationInterface, QueryRunner } from "typeorm";

export class RecentWay1798319240176 implements MigrationInterface {
    name = 'RecentWay1798319240176'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "vehicle_positions" ADD "recent" jsonb`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "vehicle_positions" DROP COLUMN "recent"`);
    }

}
