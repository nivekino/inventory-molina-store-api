import type { INestApplication } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express from 'express';
import helmet from 'helmet';
import { manejarErrorDelParser } from './common/http/body-parser-errors';
import type { EnvironmentVariables } from './config/env.validation';

/** Tope del cuerpo JSON. Si algun dia se suben archivos, iran por multipart y no pasan por aqui. */
const LIMITE_CUERPO = '1mb';

/**
 * Configura la cadena HTTP de la aplicacion: CORS, cabeceras de seguridad,
 * parsers, prefijo global y Swagger.
 *
 * Vive aqui y no dentro de `main.ts` por una razon de verificacion: la suite e2e
 * (Nivel B) llama a ESTA misma funcion. En arancode-api la e2e replicaba el
 * arranque a mano, y una copia del arranque prueba una aplicacion parecida a la
 * que se despliega, no la misma. Con una sola funcion, el orden del middleware
 * que se prueba es el orden que se despliega.
 *
 * La aplicacion se crea con `bodyParser: false` (ver main.ts y la e2e): los
 * parsers se registran aqui, en un punto conocido de la cadena.
 */
export function configureApp(
  app: NestExpressApplication,
  config: ConfigService<EnvironmentVariables, true>,
): void {
  // =========================================================================
  // Orden del middleware. Cada paso depende del anterior.
  // =========================================================================

  // 1. CORS primero, y con `credentials: true`.
  //
  //    Nunca `origin: '*'`. Con cookies de sesion un comodin NO es la opcion
  //    permisiva: el navegador rechaza `credentials: 'include'` contra
  //    `Access-Control-Allow-Origin: *`. La lista viene de CORS_ORIGINS.
  app.enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    // `Content-Disposition` NO esta entre las cabeceras que CORS expone por
    // omision: sin esta linea, un front que descargue un archivo no puede leer
    // su nombre (leccion de arancode-api).
    exposedHeaders: ['Content-Disposition'],
  });

  // 2. Cabeceras de seguridad.
  //
  //    `crossOriginResourcePolicy` en false porque el front vive en otro origen
  //    en desarrollo; el valor por omision (`same-origin`) bloquea las
  //    respuestas en el navegador.
  app.use(helmet({ crossOriginResourcePolicy: false }));

  // ⚠️ Punto de insercion reservado: cuando llegue la autenticacion con
  //    better-auth, su handler (`app.use('/api/auth', toNodeHandler(auth))`) va
  //    AQUI, ANTES de los parsers. Si un parser consume primero el stream de la
  //    peticion, el handler depende de un detalle interno de una dependencia
  //    transitiva para reconstruir el cuerpo. Acoplamiento documentado en
  //    .claude/agents/planner.md (lecciones heredadas).

  // 3. Los parsers, para todo lo demas.
  //
  //    Se registran a mano porque la aplicacion se crea con `bodyParser: false`.
  //    Sin esto, `@Body()` llega vacio en TODOS los endpoints y la validacion de
  //    zod responde 400 en cada alta.
  app.use(express.json({ limit: LIMITE_CUERPO }));
  app.use(express.urlencoded({ extended: true, limit: LIMITE_CUERPO }));

  // 4. La traduccion de los errores de los parsers, JUSTO despues de ellos.
  //
  //    Sin esto, un JSON malformado responde con el mensaje crudo del motor, que
  //    cita el inicio del cuerpo recibido — al cliente y al log en disco
  //    (hallazgo del Nivel B, ver body-parser-errors.ts).
  app.use(manejarErrorDelParser);

  // 5. Prefijo global y Swagger, ya sobre el enrutador de NestJS.
  //
  //    '/api' CON la diagonal inicial, y no es estilo: NestJS 12.0.1 monta su
  //    manejador de 404 con `app.use(prefijo, router)` usando el prefijo TAL
  //    CUAL, y Express 5 nunca casa 'api' contra '/api/...'. Con 'api' las rutas
  //    funcionan (para ellas NestJS si normaliza) pero una ruta inexistente cae
  //    al `finalhandler` de Express y responde HTML, sin el formato estandar de
  //    error ni el filtro global. Medido en el Nivel B del 2026-10-06; lo fija el
  //    caso B2 de la suite e2e.
  app.setGlobalPrefix('/api');
  configurarSwagger(app);

  // No hay `useGlobalPipes(new ValidationPipe(...))`: la validacion es por
  // endpoint con `ZodValidationPipe` y el esquema de su contrato. Un pipe global
  // de class-validator no tendria clases que validar.

  // Hooks de apagado: sin esto, `onModuleDestroy` solo corre con `app.close()` y
  // NO con una senal del sistema. En un contenedor, `docker stop` mataria el
  // proceso sin cerrar los pools de conexiones a PostgreSQL.
  app.enableShutdownHooks();
}

function configurarSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Inventario Molina API')
    .setDescription('Inventario de la tienda Molina.')
    .setVersion('0.1')
    .build();

  // No se declara `addBearerAuth`: el boton *Authorize* de Swagger pondria una
  // cabecera Authorization que esta API no lee. Cuando llegue la autenticacion
  // sera por cookie de sesion, como en arancode-api.
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);
}
