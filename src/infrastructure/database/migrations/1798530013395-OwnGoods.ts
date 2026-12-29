import { MigrationInterface, QueryRunner } from "typeorm";

export class OwnGoods1798530013395 implements MigrationInterface {
    name = 'OwnGoods1798530013395'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "sign_ups" ADD "delivers" character varying(10) NOT NULL DEFAULT 'others'`);
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"proofOfDeliveryRequired":false,"proofMethod":"signature","deliveryLinkHours":48,"lostSignalHours":2,"stopMinutes":30,"offRouteKm":2,"askDriverMinutes":10,"tellArrivals":true,"deliveriesUntil":18,"feeFrom":"paid","riderPay":"none","riderPayValue":0,"morningMessage":true,"morningAt":7,"eveningSummary":true,"eveningAt":19,"teamSize":null,"approvals":"auto","cashSecondCountFrom":0,"delivers":"others","deliveryCode":true,"tellReceivers":false,"customerUpdates":true,"customerUpdatesBy":["email"],"customerUpdatesWhen":["ready","on_the_way","delayed","nearby","delivered","failed"],"customerUpdatesEvery":0,"clientPages":true,"clientRequests":true,"customerLinks":true,"photoAlways":false,"cashAtDoor":true,"closeDay":true,"askAtlas":true,"suggestRiders":true,"codeForAll":false}'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organisation_settings" ALTER COLUMN "settings" SET DEFAULT '{"feeFrom": "paid", "askAtlas": true, "closeDay": true, "riderPay": "none", "teamSize": null, "approvals": "auto", "eveningAt": 19, "morningAt": 7, "cashAtDoor": true, "codeForAll": false, "offRouteKm": 2, "clientPages": true, "photoAlways": false, "proofMethod": "signature", "stopMinutes": 30, "deliveryCode": true, "tellArrivals": true, "customerLinks": true, "riderPayValue": 0, "suggestRiders": true, "tellReceivers": false, "clientRequests": true, "eveningSummary": true, "morningMessage": true, "customerUpdates": true, "deliveriesUntil": 18, "lostSignalHours": 2, "askDriverMinutes": 10, "customerUpdatesBy": ["email"], "deliveryLinkHours": 48, "cashSecondCountFrom": 0, "customerUpdatesWhen": ["ready", "on_the_way", "delayed", "nearby", "delivered", "failed"], "customerUpdatesEvery": 0, "proofOfDeliveryRequired": false}'`);
        await queryRunner.query(`ALTER TABLE "sign_ups" DROP COLUMN "delivers"`);
    }

}
