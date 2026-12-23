/**
 * App entry point.
 *
 * Sets up, for every request:
 *  - the /api/v1 prefix
 *  - input validation with DTOs (rejects unknown fields, converts types)
 *  - hiding @Exclude() fields (like passwordHash) from every response
 *  - Swagger docs at /docs
 */
import { ClassSerializerInterceptor, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory, Reflector } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  app.setGlobalPrefix('api/v1');
  app.enableCors();

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // strip fields not in the DTO...
      forbidNonWhitelisted: true, // ...and reject the request if any were sent
      transform: true, // turn JSON into DTO class instances
    }),
  );
  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  // Swagger docs (not exposed in production).
  if (config.get('NODE_ENV') !== 'production') {
    const doc = new DocumentBuilder()
      .setTitle('Project Atlas API')
      .setDescription('Logistics and supply chain management API.')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc), {
      swaggerOptions: { persistAuthorization: true },
    });
  }

  const port = Number(config.get('PORT') ?? 3000);
  await app.listen(port);
  Logger.log(`API on http://localhost:${port}/api/v1  |  Docs on http://localhost:${port}/docs`, 'Bootstrap');
}

bootstrap();
