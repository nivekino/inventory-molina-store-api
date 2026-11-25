import type { Mock } from 'bun:test';

/**
 * Doble tipado de un objeto: cada metodo se vuelve un `Mock` con SU MISMA firma,
 * y cada propiedad que no es funcion conserva su tipo.
 *
 * Existe porque `bun:test` no publica `jest.Mocked` (en bun-types 1.4.2 esta
 * comentado) y la convencion de la casa son los dobles tipados: un
 * `mockResolvedValue` con el tipo equivocado tiene que ser un error de
 * compilacion, no una prueba que pasa con datos que el codigo real nunca recibe.
 *
 * Uso (precedente: los specs de `src/health/`):
 *
 * ```ts
 * const probe: Mocked<DatabaseProbe> = { isReachable: mock() };
 * probe.isReachable.mockResolvedValue(true);
 * ```
 *
 * Es solo un tipo: se borra al transpilar y nunca llega al codigo de produccion.
 */
export type Mocked<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? Mock<(...args: A) => R> : T[K];
};
