import { MigrationInterface, QueryRunner } from "typeorm";

export class ChainOfCommand1798307483331 implements MigrationInterface {
    name = 'ChainOfCommand1798307483331'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "client_days" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "tenant_id" uuid NOT NULL, "partner_id" uuid NOT NULL, "day" date NOT NULL, "token" character varying(43) NOT NULL, "open_until" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_0ad3459f13652c9d2cd2db2ed4f" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_3755c64e6fde106bf9fc8c4d65" ON "client_days" ("tenant_id") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_c7bd6ba42cd7ae712a9d0e9ed5" ON "client_days" ("token") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_0d1d6200025a35456eba3966f3" ON "client_days" ("partner_id", "day") `);
        await queryRunner.query(`CREATE TABLE "client_sessions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "tenant_id" uuid NOT NULL, "partner_id" uuid NOT NULL, "token_hash" character varying(64) NOT NULL, "ends_at" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_1d615ffb9d2f3ae5b6bbebdb593" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_879f28621c4924ff068d3efaf8" ON "client_sessions" ("tenant_id") `);
        await queryRunner.query(`CREATE INDEX "IDX_f6d7f2d856405399b222d5ddcb" ON "client_sessions" ("partner_id") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_087d637cafdd237f2acb3dfc5e" ON "client_sessions" ("token_hash") `);
        await queryRunner.query(`ALTER TABLE "client_links" ADD "closed_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "client_links" ADD "code_hash" character varying(64)`);
        await queryRunner.query(`ALTER TABLE "client_links" ADD "code_ends_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "client_links" ADD "code_tries" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "client_links" ADD "codes_sent" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "client_links" ADD "codes_from" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "client_links" ADD "code_sent_at" TIMESTAMP WITH TIME ZONE`);
        // A business that already told receivers itself goes on doing that; whoever had messages off keeps them off.
        await queryRunner.query(`UPDATE "organisation_settings" SET "settings" = "settings" || jsonb_build_object('tellReceivers', coalesce(("settings"->>'customerUpdates')::boolean, false), 'customerUpdates', coalesce(("settings"->>'customerUpdates')::boolean, false))`);
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"proofOfDeliveryRequired":false,"proofMethod":"signature","deliveryLinkHours":48,"lostSignalHours":2,"stopMinutes":30,"offRouteKm":2,"askDriverMinutes":10,"tellArrivals":true,"deliveriesUntil":18,"feeFrom":"paid","riderPay":"none","riderPayValue":0,"morningMessage":true,"morningAt":7,"eveningSummary":false,"eveningAt":19,"teamSize":null,"approvals":"auto","cashSecondCountFrom":0,"deliveryCode":true,"tellReceivers":false,"customerUpdates":true,"customerUpdatesBy":["email"],"customerUpdatesWhen":["ready","on_the_way","delayed","nearby","delivered","failed"],"customerUpdatesEvery":0}'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // up set both the same. The old code knows only customerUpdates and means the receiver by it, so what is kept is whether receivers are told themselves:
        // a business that tells its clients goes back to nobody being told, rather than its receivers suddenly getting messages.
        await queryRunner.query(`UPDATE "organisation_settings" SET "settings" = ("settings" - 'tellReceivers') || jsonb_build_object('customerUpdates', coalesce(("settings"->>'customerUpdates')::boolean, false) AND coalesce(("settings"->>'tellReceivers')::boolean, false))`);
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"feeFrom": "paid", "riderPay": "none", "teamSize": null, "approvals": "auto", "eveningAt": 19, "morningAt": 7, "offRouteKm": 2, "proofMethod": "signature", "stopMinutes": 30, "deliveryCode": true, "tellArrivals": true, "riderPayValue": 0, "eveningSummary": false, "morningMessage": true, "customerUpdates": false, "deliveriesUntil": 18, "lostSignalHours": 2, "askDriverMinutes": 10, "customerUpdatesBy": ["email"], "deliveryLinkHours": 48, "cashSecondCountFrom": 0, "customerUpdatesWhen": ["ready", "on_the_way", "delayed", "nearby", "delivered", "failed"], "customerUpdatesEvery": 0, "proofOfDeliveryRequired": false}'`);
        await queryRunner.query(`ALTER TABLE "client_links" DROP COLUMN "code_sent_at"`);
        await queryRunner.query(`ALTER TABLE "client_links" DROP COLUMN "codes_from"`);
        await queryRunner.query(`ALTER TABLE "client_links" DROP COLUMN "codes_sent"`);
        await queryRunner.query(`ALTER TABLE "client_links" DROP COLUMN "code_tries"`);
        await queryRunner.query(`ALTER TABLE "client_links" DROP COLUMN "code_ends_at"`);
        await queryRunner.query(`ALTER TABLE "client_links" DROP COLUMN "code_hash"`);
        await queryRunner.query(`ALTER TABLE "client_links" DROP COLUMN "closed_at"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_087d637cafdd237f2acb3dfc5e"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_f6d7f2d856405399b222d5ddcb"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_879f28621c4924ff068d3efaf8"`);
        await queryRunner.query(`DROP TABLE "client_sessions"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_0d1d6200025a35456eba3966f3"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_c7bd6ba42cd7ae712a9d0e9ed5"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_3755c64e6fde106bf9fc8c4d65"`);
        await queryRunner.query(`DROP TABLE "client_days"`);
    }

}
