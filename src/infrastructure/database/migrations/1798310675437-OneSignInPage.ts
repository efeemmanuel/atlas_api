import { MigrationInterface, QueryRunner } from "typeorm";

export class OneSignInPage1798310675437 implements MigrationInterface {
    name = 'OneSignInPage1798310675437'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organisation_settings" DROP COLUMN "themed_sign_in"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organisation_settings" ADD "themed_sign_in" boolean NOT NULL DEFAULT false`);
    }

}
