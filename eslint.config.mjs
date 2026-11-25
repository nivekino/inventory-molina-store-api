// @ts-check
//
// Configuracion plana de ESLint 10 (unico formato soportado: .eslintrc desaparecio en la v10).
//
// Cuatro capas, cada una con su justificacion:
//   1. src/ y test/ (TypeScript): reglas estrictas CON informacion de tipos
//      (strictTypeChecked + stylisticTypeChecked de typescript-eslint).
//   2. Pruebas (*.spec.ts y test/): eslint-plugin-jest. Vigila lo que el CHECK 3c del gate no
//      puede ver: un it() sin expect, un .only que convierte la bateria en mentira, un expect
//      condicional que pasa por cualquiera de dos caminos.
//   3. La REGLA DE DEPENDENCIA de la arquitectura limpia (domain <- application <- presentation /
//      infrastructure). Una convencion que solo vive en un documento se erosiona en el primer
//      import comodo; aqui es un error de lint, y el lint es el CHECK 5c del gate.
//   4. scripts/**/*.mjs y este archivo: JavaScript que corre en Bun, sin reglas de tipos.
// Prettier se aplica al final como regla (prettier/prettier) y apaga las reglas de formato que
// chocarian con el.
//
// Nota: todo corre local; el linter no envia nada a servicios externos.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import jest from 'eslint-plugin-jest';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// --- Regla de dependencia: piezas reutilizables -----------------------------------------------
// `regex` y no `group`: los patrones de tipo gitignore no casan de forma confiable con rutas
// relativas que empiezan con `../`, y justo asi se escriben los imports entre capas.
const capa = (nombres) => `(^|/)(${nombres})(/|$)`;

const PROHIBIDO_EN_DOMINIO = [
  {
    regex: '^@nestjs/',
    message:
      'domain es TypeScript puro: sin NestJS. Las reglas de negocio no dependen del framework que ' +
      'las sirve (ver CLAUDE.md, Arquitectura).',
  },
  {
    regex: '^(typeorm|zod|express|pg|winston|rxjs)$',
    message:
      'domain no depende de ORM, validacion de contratos, HTTP ni logging. Si una regla necesita ' +
      'esto, no es una regla de dominio: va en application o en infrastructure.',
  },
  {
    regex: capa('application|infrastructure|presentation'),
    message:
      'domain es la capa mas interna: no importa de ninguna otra. Invierte la dependencia con un ' +
      'puerto en application/ports.',
  },
  {
    regex: '(^|/)common/(?!domain/)',
    message:
      'domain solo puede usar common/domain (el nucleo compartido), no la infraestructura transversal.',
  },
];

const PROHIBIDO_EN_APLICACION = [
  {
    regex: '^@nestjs/(?!common$)',
    message:
      'application solo usa @nestjs/common, y solo para la inyeccion (Injectable, Inject, ' +
      'LoggerService). Swagger, TypeORM y la plataforma HTTP son de las capas externas.',
  },
  {
    regex: '^(typeorm|zod|express|pg)$',
    message:
      'application orquesta casos de uso contra PUERTOS: la persistencia la implementa ' +
      'infrastructure y el contrato HTTP (zod) lo valida presentation.',
  },
  {
    regex: capa('infrastructure|presentation'),
    message:
      'application no conoce sus adaptadores. Declara el puerto en application/ports y deja que el ' +
      'modulo enlace la implementacion.',
  },
  {
    regex: '(^|/)common/(pipes|swagger|filters|interceptors)(/|$)',
    message: 'pipes, Swagger, filtros e interceptores son de presentation, no de application.',
  },
];

// En application, de @nestjs/common solo se permite lo necesario para la inyeccion. Sin esta
// lista, un `throw new NotFoundException()` dentro de un caso de uso lo acoplaria a HTTP: el
// caso de uso lanza un DomainError y el HttpExceptionFilter lo traduce.
const NEST_COMMON_EN_APLICACION = {
  name: '@nestjs/common',
  allowImportNames: ['Inject', 'Injectable', 'LoggerService'],
  message:
    'En application solo Inject, Injectable y LoggerService. Las excepciones HTTP no son de esta ' +
    'capa: lanza un DomainError (src/common/domain) y el filtro global lo traduce.',
};

const PROHIBIDO_EN_PRESENTACION = [
  {
    regex: '^(typeorm|@nestjs/typeorm|pg)$',
    message: 'presentation no toca la base: llama a un caso de uso de application.',
  },
  {
    regex: capa('infrastructure'),
    message: 'presentation no conoce los adaptadores: depende de los casos de uso de application.',
  },
];

const PROHIBIDO_EN_INFRAESTRUCTURA = [
  {
    regex: capa('presentation'),
    message: 'infrastructure implementa puertos; no depende de controladores ni de DTOs HTTP.',
  },
];

export default defineConfig(
  globalIgnores(['dist/**', 'coverage/**', 'node_modules/**', 'logs/**', 'sql/**']),

  // --- 1. Codigo TypeScript de la API y sus pruebas -----------------------------------------
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // NestJS declara modulos y guards como clases sin miembros (`@Module() class AppModule {}`):
      // el decorador ES el contenido. Sin esta opcion, strictTypeChecked marcaria cada modulo.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      // Los mensajes de log y de error interpolan codigos de estado y cantidades (number).
      // Cualquier otro tipo (objetos, nullish, any) sigue prohibido en plantillas: ahi se cuelan
      // datos sensibles.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },

  // --- 2. Pruebas: unitarias (src/**/*.spec.ts) y e2e (test/) -------------------------------
  {
    files: ['src/**/*.spec.ts', 'test/**/*.ts'],
    extends: [jest.configs['flat/recommended'], jest.configs['flat/style']],
    // Las pruebas corren con `bun test` e importan `describe`, `it`, `expect` y `mock`
    // EXPLICITAMENTE de 'bun:test' (no hay globales). Sin esta opcion el plugin solo reconoce
    // las funciones de Jest, y todas sus reglas —expect-expect, no-focused-tests,
    // no-conditional-expect— dejan de aplicarse EN SILENCIO: el lint sigue en verde porque no
    // encuentra ninguna prueba que revisar. Verificado con prueba negativa el 2026-10-06.
    settings: { jest: { globalPackage: 'bun:test' } },
    rules: {
      // Un test sin expect "pasa" y no prueba nada: es exactamente el hueco que CHECKPOINTS.MD
      // le deja al reviewer. Aqui se vuelve error de lint.
      'jest/expect-expect': 'error',
      // .only reduce la bateria a un test y deja el gate en verde con el resto sin correr.
      'jest/no-focused-tests': 'error',
      // Un expect dentro de if/else pasa por cualquiera de los dos caminos: no fija comportamiento.
      'jest/no-conditional-expect': 'error',
      // `expect(servicio.metodo).toHaveBeenCalled()` dispara unbound-method en typescript-eslint;
      // la variante de eslint-plugin-jest entiende los matchers y no da falsos positivos.
      '@typescript-eslint/unbound-method': 'off',
      'jest/unbound-method': 'error',
      // Vigila APIs obsoletas DE JEST (jest.resetModuleRegistry y similares) y necesita el
      // paquete `jest` instalado para detectar su version: sin el, revienta el lint entero. Con
      // bun:test esas APIs no existen, asi que la regla no tiene nada que vigilar.
      'jest/no-deprecated-functions': 'off',
    },
  },

  // --- 3. Regla de dependencia de la arquitectura limpia ------------------------------------
  // Aplica tambien a los specs de cada capa: una prueba de dominio que necesitara TypeORM
  // estaria probando otra cosa. Los `*.module.ts` quedan fuera a proposito: son la raiz de
  // composicion de cada feature, el unico lugar que conoce todas las capas para enlazarlas.
  {
    files: ['src/*/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: PROHIBIDO_EN_DOMINIO }],
    },
  },
  {
    files: ['src/*/application/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [NEST_COMMON_EN_APLICACION], patterns: PROHIBIDO_EN_APLICACION },
      ],
    },
  },
  {
    files: ['src/*/presentation/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: PROHIBIDO_EN_PRESENTACION }],
    },
  },
  {
    files: ['src/*/infrastructure/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: PROHIBIDO_EN_INFRAESTRUCTURA }],
    },
  },

  // --- 4. Scripts del harness y de base de datos, y esta configuracion: JavaScript plano ------
  {
    files: ['scripts/**/*.mjs', 'eslint.config.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      // `Bun` es el global del runtime (Bun.version, Bun.Transpiler en el gate).
      globals: { ...globals.node, Bun: 'readonly' },
    },
  },

  eslintPluginPrettierRecommended,
);
