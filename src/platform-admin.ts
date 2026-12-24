/**
 * Makes a platform admin, or resets one who lost their password or phone. Run on the server only:
 *
 *   npm run platform:admin -- ada@example.com "Ada Okafor"
 *
 * It prints a temporary password. The first sign-in (web app, /platform/login) sets their own and an authenticator app.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { PlatformAuthService } from './modules/platform/platform-auth.service';

async function run() {
  const [email, ...name] = process.argv.slice(2);
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
    console.error('Give an email and a name:  npm run platform:admin -- ada@example.com "Ada Okafor"');
    process.exit(1);
  }
  // Windows shells can pass quotes on as ^ or " around the words.
  const fullName = name.join(' ').replace(/[\^"]/g, '').trim();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const made = await app.get(PlatformAuthService).createOrReset(email, fullName || undefined);
  console.log(`\n${made.reset ? 'Reset' : 'Created'} platform admin ${made.email}\nTemporary password: ${made.password}\nSign in at /platform/login. It will ask for your own password and an authenticator app.\n`);
  await app.close();
}
run();
