import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { Server } from 'node:http';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import type { EnvironmentVariables } from '../src/config/env.validation';

/**
 * Suite de **Nivel B**: comportamiento contra PostgreSQL real.
 *
 * Prueba lo que el Nivel A no puede alcanzar por construccion, porque corre con
 * mocks (ver docs/verifications.md seccion 1):
 *
 *   B1  La salud contra una base REAL: que `TypeormDatabaseProbe` hable con
 *       PostgreSQL de verdad y que el envoltorio estandar salga por la cadena
 *       real de Express, con el interceptor global puesto.
 *   B2  El formato estandar de error en la cadena real, con el filtro global
 *       puesto, y sin detalle interno en el cuerpo.
 *   B3  Que el documento de Swagger se construya: un esquema de zod que no se
 *       puede convertir a JSON Schema hace fallar el arranque, no los tests.
 *   B4  Que las migraciones se aplicaron: `schema_migrations` existe.
 *   B5  Que un cuerpo malformado no regrese citado en el error (los parsers de
 *       Express corren antes que NestJS: solo se ve con la cadena real).
 *
 * La aplicacion se configura con `configureApp`, la MISMA funcion que usa
 * main.ts: la cadena de middleware que se prueba es la que se despliega.
 *
 * Se OMITE (skip) salvo que `E2E_BASE_DESECHABLE=1` y las variables `DB_*` esten
 * puestas. NUNCA se apunta a una base con datos reales: usa el PostgreSQL
 * desechable de compose.yaml (`bun run test:e2e:docker`).
 *
 * Por que la bandera explicita, y no solo `DB_*`: Bun CARGA `.env` SOLO, en
 * cualquier proceso. Con Jest, `DB_*` solo existian si alguien las ponia a
 * proposito; con Bun, un `.env` de desarrollo las pone siempre — y el dia que ese
 * archivo apunte a la base de la tienda, `bun test` correria la suite contra el
 * inventario real. Los scripts usan ademas `--no-env-file`, pero la bandera es la
 * puerta que no depende de que alguien recuerde un argumento: la ponen SOLO
 * `scripts/e2e-docker.mjs` y el job de CI, que levantan su propia base vacia.
 */
const hayBaseDesechable = Boolean(
  process.env.E2E_BASE_DESECHABLE === '1' && process.env.DB_HOST && process.env.DB_NAME,
);
const describeSiHayBase = hayBaseDesechable ? describe : describe.skip;

describeSiHayBase('Inventario Molina API (Nivel B, PostgreSQL real)', () => {
  // `NestExpressApplication` y no `INestApplication`: con la interfaz generica,
  // `getHttpServer()` devuelve `any` y cada `request(servidor)` dispararia
  // `no-unsafe-argument`. La variante de Express ya lo tipa como `Server`.
  let app: NestExpressApplication;
  let servidor: Server;

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({ imports: [AppModule] }).compile();

    // Mismas opciones de creacion que main.ts: sin los parsers de NestJS, porque
    // `configureApp` registra los suyos.
    app = modulo.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app, app.get<ConfigService<EnvironmentVariables, true>>(ConfigService));
    await app.init();

    servidor = app.getHttpServer();
  });

  afterAll(async () => {
    if (hayBaseDesechable) await app.close();
  });

  it('B1 - GET /api/ reporta la base como up dentro del envoltorio estandar', async () => {
    const respuesta = await request(servidor).get('/api/').expect(200);

    expect(respuesta.body).toEqual({
      statusCode: 200,
      message: 'OK',
      resource: {
        msg: 'API de inventario operativa',
        service: 'inventory-molina-store-api',
        database: 'up',
      },
      isError: false,
    });
  });

  it('B2 - una ruta inexistente responde 404 con el formato estandar de error', async () => {
    const respuesta = await request(servidor).get('/api/ruta-que-no-existe').expect(404);

    expect(respuesta.body).toMatchObject({ statusCode: 404, isError: true });
  });

  it('B2 - el cuerpo del error no filtra detalle interno', async () => {
    const respuesta = await request(servidor).get('/api/ruta-que-no-existe');

    expect(JSON.stringify(respuesta.body)).not.toMatch(/postgres|password|stack/i);
  });

  /**
   * Hallazgo del Nivel B del 2026-10-06: sin `manejarErrorDelParser`, NestJS
   * respondia el mensaje crudo de V8, que cita el inicio del cuerpo recibido.
   */
  it('B5 - un JSON malformado responde 400 con el formato estandar y sin citar el cuerpo', async () => {
    const respuesta = await request(servidor)
      .post('/api/')
      .set('Content-Type', 'application/json')
      .send('{"password": no-se-debe-ver');

    expect({ estado: respuesta.status, cuerpo: respuesta.body as unknown }).toEqual({
      estado: 400,
      cuerpo: {
        statusCode: 400,
        message: 'El cuerpo de la peticion no es JSON valido.',
        isError: true,
      },
    });
  });

  it('B3 - publica el documento de Swagger en /api/docs', async () => {
    const respuesta = await request(servidor).get('/api/docs');

    expect(respuesta.status).toBe(200);
  });

  it('B4 - la tabla schema_migrations existe: las migraciones se aplicaron', async () => {
    const filas: unknown = await app
      .get(DataSource)
      .query(`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS existe`);

    expect(filas).toEqual([{ existe: true }]);
  });
});
