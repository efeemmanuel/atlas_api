import { MigrationInterface, QueryRunner } from "typeorm";

export class SecondStep1798359276277 implements MigrationInterface {
    name = 'SecondStep1798359276277'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "sign_in_codes" ("user_id" uuid NOT NULL, "tenant_id" uuid NOT NULL, "code_hash" character varying(64), "ends_at" TIMESTAMP WITH TIME ZONE NOT NULL, "sent_at" TIMESTAMP WITH TIME ZONE NOT NULL, "sent" integer NOT NULL DEFAULT '1', "sent_from" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_01487bdbedf91b5d5b4cb69963a" PRIMARY KEY ("user_id"))`);
        await queryRunner.query(`CREATE TABLE "known_devices" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "tenant_id" uuid NOT NULL, "user_id" uuid NOT NULL, "key_hash" character varying(64) NOT NULL, "name" character varying(60) NOT NULL, "trusted_until" TIMESTAMP WITH TIME ZONE, "last_seen_at" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_f1337dfd94ae70a64a4c50e52ea" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_50705b0e85f3653ddc4e17de68" ON "known_devices" ("tenant_id") `);
        await queryRunner.query(`CREATE INDEX "IDX_9a86826243304385e7b1185bfe" ON "known_devices" ("user_id") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_d255a85c40b06cf3ae2a57c783" ON "known_devices" ("key_hash") `);
        await queryRunner.query(`ALTER TABLE "users" ADD "app_secret" character varying(200)`);
        await queryRunner.query(`ALTER TABLE "users" ADD "app_on_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "users" ADD "app_last_step" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "refresh_tokens" ADD "device_id" uuid`);
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"proofOfDeliveryRequired":false,"proofMethod":"signature","deliveryLinkHours":48,"lostSignalHours":2,"stopMinutes":30,"offRouteKm":2,"askDriverMinutes":10,"tellArrivals":true,"deliveriesUntil":18,"feeFrom":"paid","riderPay":"none","riderPayValue":0,"morningMessage":true,"morningAt":7,"eveningSummary":true,"eveningAt":19,"teamSize":null,"approvals":"auto","cashSecondCountFrom":0,"deliveryCode":true,"tellReceivers":false,"customerUpdates":true,"customerUpdatesBy":["email"],"customerUpdatesWhen":["ready","on_the_way","delayed","nearby","delivered","failed"],"customerUpdatesEvery":0,"clientPages":true,"clientRequests":true,"customerLinks":true,"photoAlways":false,"cashAtDoor":true,"closeDay":true,"askAtlas":true,"suggestRiders":true,"codeForAll":false}'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"feeFrom": "paid", "askAtlas": true, "closeDay": true, "riderPay": "none", "teamSize": null, "approvals": "auto", "eveningAt": 19, "morningAt": 7, "cashAtDoor": true, "offRouteKm": 2, "clientPages": true, "photoAlways": false, "proofMethod": "signature", "stopMinutes": 30, "deliveryCode": true, "tellArrivals": true, "customerLinks": true, "riderPayValue": 0, "suggestRiders": true, "tellReceivers": false, "clientRequests": true, "eveningSummary": true, "morningMessage": true, "customerUpdates": true, "deliveriesUntil": 18, "lostSignalHours": 2, "askDriverMinutes": 10, "customerUpdatesBy": ["email"], "deliveryLinkHours": 48, "cashSecondCountFrom": 0, "customerUpdatesWhen": ["ready", "on_the_way", "delayed", "nearby", "delivered", "failed"], "customerUpdatesEvery": 0, "proofOfDeliveryRequired": false}'`);
        await queryRunner.query(`ALTER TABLE "refresh_tokens" DROP COLUMN "device_id"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "app_last_step"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "app_on_at"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "app_secret"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_d255a85c40b06cf3ae2a57c783"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_9a86826243304385e7b1185bfe"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_50705b0e85f3653ddc4e17de68"`);
        await queryRunner.query(`DROP TABLE "known_devices"`);
        await queryRunner.query(`DROP TABLE "sign_in_codes"`);
    }

}
