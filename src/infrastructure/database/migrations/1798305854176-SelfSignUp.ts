import { MigrationInterface, QueryRunner } from "typeorm";

export class SelfSignUp1798305854176 implements MigrationInterface {
    name = 'SelfSignUp1798305854176'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "sign_ups" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "business_name" character varying(150) NOT NULL, "full_name" character varying(150) NOT NULL, "email" character varying(254) NOT NULL, "phone" character varying(20), "password_hash" character varying(100) NOT NULL, "terms_version" integer, "code_hash" character varying(64), "code_ends_at" TIMESTAMP WITH TIME ZONE NOT NULL, "tries" integer NOT NULL DEFAULT '0', "sends" integer NOT NULL DEFAULT '1', "sent_at" TIMESTAMP WITH TIME ZONE NOT NULL, "ip" character varying(64), "confirmed_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_d8e8e51c1ab5256fd6adbb1b566" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_9b05a8b37a86d0f9e4bdaf4afa" ON "sign_ups" ("email") `);
        await queryRunner.query(`CREATE TABLE "sign_up_settings" ("id" integer NOT NULL DEFAULT '1', "open" boolean NOT NULL DEFAULT true, "approve_first" boolean NOT NULL DEFAULT false, "plan_id" uuid, "max_questions" integer DEFAULT '50', "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_c1a313a550583f8b7ad8cdb0e87" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "tenant_setups" ADD "trial_ends_on" date`);
        await queryRunner.query(`ALTER TABLE "tenant_setups" ADD "trial_told_at" TIMESTAMP WITH TIME ZONE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "tenant_setups" DROP COLUMN "trial_told_at"`);
        await queryRunner.query(`ALTER TABLE "tenant_setups" DROP COLUMN "trial_ends_on"`);
        await queryRunner.query(`DROP TABLE "sign_up_settings"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_9b05a8b37a86d0f9e4bdaf4afa"`);
        await queryRunner.query(`DROP TABLE "sign_ups"`);
    }

}
