import { MigrationInterface, QueryRunner } from "typeorm";

export class SettingsSwitches1798309259838 implements MigrationInterface {
    name = 'SettingsSwitches1798309259838'

    public async up(queryRunner: QueryRunner): Promise<void> {
        // On by itself for new businesses only: one that never chose keeps what it had, which was off.
        await queryRunner.query(`UPDATE "organisation_settings" SET "settings" = coalesce("settings", '{}'::jsonb) || '{"eveningSummary":false}' WHERE "settings"->>'eveningSummary' IS NULL`);
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"proofOfDeliveryRequired":false,"proofMethod":"signature","deliveryLinkHours":48,"lostSignalHours":2,"stopMinutes":30,"offRouteKm":2,"askDriverMinutes":10,"tellArrivals":true,"deliveriesUntil":18,"feeFrom":"paid","riderPay":"none","riderPayValue":0,"morningMessage":true,"morningAt":7,"eveningSummary":true,"eveningAt":19,"teamSize":null,"approvals":"auto","cashSecondCountFrom":0,"deliveryCode":true,"tellReceivers":false,"customerUpdates":true,"customerUpdatesBy":["email"],"customerUpdatesWhen":["ready","on_the_way","delayed","nearby","delivered","failed"],"customerUpdatesEvery":0,"clientPages":true,"clientRequests":true,"customerLinks":true,"photoAlways":false,"cashAtDoor":true,"closeDay":true,"askAtlas":true,"suggestRiders":true}'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"feeFrom": "paid", "riderPay": "none", "teamSize": null, "approvals": "auto", "eveningAt": 19, "morningAt": 7, "offRouteKm": 2, "proofMethod": "signature", "stopMinutes": 30, "deliveryCode": true, "tellArrivals": true, "riderPayValue": 0, "tellReceivers": false, "eveningSummary": false, "morningMessage": true, "customerUpdates": true, "deliveriesUntil": 18, "lostSignalHours": 2, "askDriverMinutes": 10, "customerUpdatesBy": ["email"], "deliveryLinkHours": 48, "cashSecondCountFrom": 0, "customerUpdatesWhen": ["ready", "on_the_way", "delayed", "nearby", "delivered", "failed"], "customerUpdatesEvery": 0, "proofOfDeliveryRequired": false}'`);
    }

}
