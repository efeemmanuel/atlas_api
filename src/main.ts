/**
 * App entry point.
 *
 * Sets up, for every request:
 *  - the /api/v1 prefix
 *  - safety headers, and only the web app's address may call from a browser
 *  - the visitor's real address, when the request comes through the web app (TRUST_PROXY)
 *  - input validation with DTOs (rejects unknown fields, converts types)
 *  - dots instead of private details, for whoever may not see them
 *  - hiding @Exclude() fields (like passwordHash) from every response
 *  - Swagger docs at /docs
 */
import { ClassSerializerInterceptor, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrivateDetailsInterceptor } from './modules/access/private-details.interceptor';
import type { NextFunction, Request, Response } from 'express';
import { BadValueFilter } from './common/bad-value.filter';
import { whichPage } from './common/slow-queries';
import { requestCache } from './common/request-cache';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);

  // A signature or a photo from the door comes as text inside the answer.
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api/v1');
  app.disable('x-powered-by');
  // Browsers only ever talk to the web app, which talks to us. No other site may read answers in somebody's browser.
  app.enableCors({ origin: config.get<string>('WEB_APP_URL')?.replace(/\/$/, '') ?? false });
  const live = config.get('NODE_ENV') === 'production';
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', ...(live && { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' }) });
    next();
  });
  app.use(requestCache);
  app.use(whichPage);
  // When the server is told to stop, background work finishes or is handed over first (JobsService).
  app.enableShutdownHooks();
  // Requests from the web app carry the visitor's address in X-Forwarded-For. It is believed only from the
  // servers listed here, so nobody else can fake an address to get around the request limits.
  const proxies = config.get<string>('TRUST_PROXY')?.split(',').map((p) => p.trim()).filter(Boolean);
  if (proxies?.length) app.set('trust proxy', proxies);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // strip fields not in the DTO...
      forbidNonWhitelisted: true, // ...and reject the request if any were sent
      transform: true, // turn JSON into DTO class instances
    }),
  );
  app.useGlobalInterceptors(app.get(PrivateDetailsInterceptor), new ClassSerializerInterceptor(app.get(Reflector)));

  app.useGlobalFilters(new BadValueFilter(app.get(HttpAdapterHost).httpAdapter));

  // Swagger docs (not exposed in production).
  if (!live) {
    const doc = new DocumentBuilder()
      .setTitle('Project Atlas API')
      .setDescription('deliveries management API.')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc), {
      swaggerOptions: { persistAuthorization: true },
    });
  }

  // The web app keeps connections open between calls. Node's default closes them after 5 quiet seconds, sometimes
  // just as the next call arrives, which fails it. Longer than any proxy in front, so the other side closes first.
  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const port = Number(config.get('PORT') ?? 3000);
  await app.listen(port);
  Logger.log(`API on http://localhost:${port}/api/v1  |  Docs on http://localhost:${port}/docs`, 'Bootstrap');
}

bootstrap();
