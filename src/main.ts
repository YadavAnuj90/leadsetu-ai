import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Leadsetu AI Gateway Service')
    .setDescription(
      'Internal AI microservice for Leadsetu CRM — Gemini/OpenAI/Claude routing, tenant RAG, RBAC/Approval/Budget policies, and the 3 Indian B2B CRM AI Pillars.',
    )
    .setVersion('0.1.0')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document);

  const port = Number(process.env.PORT || 3002);
  await app.listen(port);
  console.log(`Leadsetu AI Gateway listening on http://localhost:${port}`);
}

bootstrap();
