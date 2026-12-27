import { MigrationInterface, QueryRunner } from 'typeorm';

/** Every token of one sign-in shares `sign_in`, so signing out ends the access token too. Older rows have none and simply run out. */
export class SignInEnds1798400000000 implements MigrationInterface {
  name = 'SignInEnds1798400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "refresh_tokens" ADD "sign_in" uuid`);
    await q.query(`CREATE INDEX "IDX_refresh_tokens_sign_in" ON "refresh_tokens" ("sign_in") `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "public"."IDX_refresh_tokens_sign_in"`);
    await q.query(`ALTER TABLE "refresh_tokens" DROP COLUMN "sign_in"`);
  }
}
