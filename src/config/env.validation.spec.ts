import { describe, expect, it } from 'bun:test';
import { validateEnv } from './env.validation';

/**
 * Entorno minimo valido. Cada prueba lo altera en un solo campo. Todo inventado:
 * nunca una credencial real, porque un spec queda en el historial de git.
 */
const base = {
  DB_HOST: 'localhost',
  DB_PORT: '5433',
  DB_USER: 'postgres',
  DB_PASS: 'solo-local',
  DB_NAME: 'inventario',
  CORS_ORIGINS: 'http://localhost:5173',
};

/** Devuelve el mensaje con el que `validateEnv` rechazo el entorno. */
function mensajeDeError(entorno: Record<string, unknown>): string {
  try {
    validateEnv(entorno);
  } catch (e) {
    return e instanceof Error ? e.message : JSON.stringify(e);
  }
  return '';
}

describe('validateEnv', () => {
  it('convierte a numero el PORT que el entorno siempre entrega como cadena', () => {
    // Es el caso que rompe la validacion basada en clases: el entorno NUNCA
    // entrega un numero, siempre una cadena.
    const resultado = validateEnv({ ...base, PORT: '3000' });
    expect(resultado.PORT).toBe(3000);
  });

  it('aplica 3000 como PORT por omision cuando la variable no viene', () => {
    expect(validateEnv(base).PORT).toBe(3000);
  });

  it('aplica development como NODE_ENV por omision', () => {
    expect(validateEnv(base).NODE_ENV).toBe('development');
  });

  it('parte CORS_ORIGINS en un arreglo, para que el arranque no vuelva a partir la cadena', () => {
    const resultado = validateEnv({
      ...base,
      CORS_ORIGINS: 'http://localhost:5173, https://inventario.example',
    });
    expect(resultado.CORS_ORIGINS).toEqual(['http://localhost:5173', 'https://inventario.example']);
  });

  /**
   * Prueba negativa heredada de arancode-api: `z.url()` a secas acepta
   * `localhost:5173` como URL valida, y el sintoma seria un CORS que rechaza al
   * front sin explicar por que.
   */
  it('rechaza un origen de CORS sin esquema http o https', () => {
    expect(() => validateEnv({ ...base, CORS_ORIGINS: 'localhost:5173' })).toThrow(/CORS_ORIGINS/);
  });

  it('rechaza un DB_PORT fuera del rango de puertos', () => {
    expect(() => validateEnv({ ...base, DB_PORT: '70000' })).toThrow(/DB_PORT/);
  });

  it('rechaza un NODE_ENV que no es development, production ni test', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('nombra TODAS las variables que fallaron, no solo la primera', () => {
    // Arrancar, corregir una variable, volver a arrancar y descubrir la
    // siguiente es el ciclo que este comportamiento evita.
    expect(() => validateEnv({})).toThrow(/DB_HOST(.|\n)*DB_NAME/);
  });

  /**
   * El mensaje de error de arranque aparece en la consola y, en un contenedor,
   * en su log. Nombra la variable que fallo, nunca su contenido.
   */
  it('nombra DB_PORT sin incluir su valor en el mensaje de error', () => {
    const valorInvalido = 'no-es-un-puerto-pero-tampoco-debe-salir';

    const mensaje = mensajeDeError({ ...base, DB_PORT: valorInvalido });

    expect(mensaje).toContain('DB_PORT');
    expect(mensaje).not.toContain(valorInvalido);
  });

  it('nombra DB_PASS cuando falta, sin valor por omision que lo oculte', () => {
    // `delete` y no destructuring: la variable descartada del destructuring
    // dispararia no-unused-vars (misma decision que en zod-swagger.ts).
    const sinClave: Record<string, unknown> = { ...base };
    delete sinClave.DB_PASS;

    expect(mensajeDeError(sinClave)).toContain('DB_PASS');
  });
});
