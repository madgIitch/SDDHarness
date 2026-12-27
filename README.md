# SDDHarness

Harness de **Spec-Driven Development** para agentes de código (Claude Code, Codex o cualquier CLI). No lanza ningún LLM: el agente de tu sesión entrevista, escribe tests e implementa; el harness guarda el estado, ejecuta gates deterministas y deja memoria versionada en `docs/`, `spec/` y `progress/`.

## Instalar o actualizar

Desde la raíz del repo (necesita `git` y `node` ≥ 18):

Copia solo la línea que necesites (no el bloque entero).

Repo nuevo (si aún no es un repo git, lo crea):

```bash
npx -y github:madgIitch/SDDHarness init
```

Repo existente, también con la versión bash antigua. `--commit` commitea solo los ficheros del harness:

```bash
npx -y github:madgIitch/SDDHarness upgrade --commit
```

Diagnóstico, sin cambiar nada:

```bash
npx -y github:madgIitch/SDDHarness doctor
```

Opcional, sonido al terminar y al pedir permiso (configuración de tu usuario de Claude Code, todos los proyectos):

```bash
npx -y github:madgIitch/SDDHarness sounds
```

`init` y `upgrade` son idempotentes y no destructivos: reescriben el código del harness (`.harness/*.mjs`, hook, roles) y `HARNESS.md`, y **nunca** pisan `docs/`, `spec/`, `progress/`, `spec.json` ni tus gates (solo arreglan lo que la versión antigua generaba mal).

Para fijar una versión: `npx -y github:madgIitch/SDDHarness#v2.0.0 upgrade`.

## Migrar un repo con la versión bash

```bash
cd mi-repo
npx -y github:madgIitch/SDDHarness upgrade --commit
```

Qué hace en la migración:

- Copia los scripts nuevos a `.harness/` y escribe `.harness/VERSION`.
- **Gates:** conserva tus comandos. Quita `--format unix` (ya no existe en ESLint 9) y añade `testFileCmd` si lo puede detectar.
- **spec.json:** añade las reglas nuevas y los estados `testing`/`in_progress`. Las features ya aprobadas siguen el flujo antiguo (sin fase de tests); las que apruebes a partir de ahora serán test-first.
- **HARNESS.md:** el antiguo pasa a `docs/HARNESS.legacy.md` y su sección `## Ramas` se copia a `docs/CONVENTIONS.md`. El nuevo lo gestiona el harness; tus reglas propias van en `docs/CONVENTIONS.md`.
- `init.sh` del repo pasa a ser un shim que llama a `npx` (así `bash init.sh` sigue funcionando).
- `CLAUDE.md`/`AGENTS.md`: el puntero de instalación pasa a `npx`.
- `.gitignore`: `.harness/logs/` y `.harness/frozen/`; si había logs versionados, los saca del índice (los archivos se quedan).
- Instala el hook de Claude Code en `.claude/settings.json` (fusiona con lo que haya).

Repasa lo que imprime en «A revisar» y corre `doctor`.

## El flujo

```text
interview → critique → (crítico con contexto limpio, dev decide los ❓) → answer → approve (dev)
  → start → [testing] tests de aceptación en rojo → tests-ready (congela)
  → [in_progress] implementar → --verify (gates + commit)
  → [review_pending] revisión del diff + smoke test → done
```

| Comando | Qué hace |
|--|--|
| `node .harness/spec.mjs interview <id>` | Plantilla de entrevista (8 dimensiones + revisión adversarial) |
| `node .harness/spec.mjs critique <id>` | Plantilla de crítica ligada al acceptance actual (ronda 1 busca, ronda 2 verifica; máximo 2) |
| `node .harness/spec.mjs critique <id> --sellar` | (dev) Da la crítica por buena para el acceptance actual sin otra ronda |
| `node .harness/spec.mjs answer <id>` | Valida cobertura y crítica vigente (sin ❓, cada punto con su `[Rn]`) → `spec_ready` |
| `node .harness/spec.mjs approve <id>` | (dev) Muestra las suposiciones que apruebas y escribe `spec/<id>-<name>/` |
| `node .harness/spec.mjs start <id>` | Empieza: comprueba dependencias y una-a-la-vez → `testing` |
| `node .harness/spec.mjs tests-ready <id>` | Solo tests, un test por criterio (`[<id>/R<n>]`), en rojo → congela → `in_progress` |
| `node .harness/orchestrator.mjs --verify <id>` | Gates (incluye `frozen-tests` y `diff-scope`) → commit → `review_pending` |
| `node .harness/spec.mjs done <id>` | Exige `progress/diffreview_<name>.md` con `Veredicto: APROBADO` |
| `node .harness/spec.mjs restore-tests <id>` | Restaura los tests congelados |
| `node .harness/spec.mjs amend-tests <id> "motivo"` / `--cerrar` | (dev) Enmienda de un test congelado que está mal; deja el diff en `progress/test-amendments_<name>.md` |
| `node .harness/spec.mjs test-support <id> <ruta>…` | (dev) Fixtures que se pueden escribir en la fase de tests |
| `node .harness/spec.mjs test-patterns "<patrón>"…` | (dev) Patrones extra que cuentan como test |
| `node .harness/spec.mjs scope <id> <ruta\|glob>…` | (dev) Ajusta el scope de una feature aprobada sin reabrir la entrevista (queda en su `design.md`) |
| `node .harness/spec.mjs leccion "…"` / `leccion L<n> --check "…"` | Corrección → check (`docs/LESSONS.md`) |
| `node .harness/spec.mjs rule <clave> <valor>` | (dev) Cambia una regla de `spec.json` |
| `node .harness/spec.mjs max-active <n>` | (dev) Cuántas features pueden estar abiertas a la vez |
| `node .harness/spec.mjs test-cmd "<glob>" "<cmd {files}>"` | (dev) Con qué se ejecuta cada tipo de test (uno por lenguaje; `"*"` para todos) |
| `node .harness/orchestrator.mjs --dry-run` | Cola, en curso, dependencias, caducadas, apartadas, pospuestas |
| `shelve`/`unshelve`, `postpone`/`unpostpone` | Apartar o posponer (con motivo o disparador) |

### Fábrica (inspirada en la charla de Lauren Tan, «All Code Is Slop (Except Mine)»)

- **Objetivo con sus palabras** antes de empezar: `start` exige `--objetivo` y un `--hecho-cuando` medible → `spec/<id>-<name>/goal.md`.
- **Cada corrección se convierte en un check:** `spec.mjs leccion "…"` la abre en `docs/LESSONS.md` y `leccion L<n> --check "…"` la cierra cuando un diseño, lint, test o regla del guard la hace imposible.
- **Prueba usando la app** (`rules.require_proof`): `sdd-verifier` sigue `docs/FEATURE_MAP.md` y deja una prueba por criterio en `progress/proof_<name>.md`.
- **Enjambre que intenta romperlo** (`rules.break_review`): varios `sdd-breaker`, uno por ángulo, → `progress/breakreview_<name>.md`.
- **Malas hierbas:** `sdd-weeder` quita el código viejo que incumple las lecciones cerradas.
- Repos nuevos: todo activo. Repos que actualizan: prueba y enjambre desactivados hasta tener mapa y herramienta de verificación (`spec.mjs rule require_proof true`).

### Decisiones del dev sin comandos

Los comandos marcados como «(dev)» los decide el dev, pero no los teclea: el agente le pregunta con opciones y, con un sí, los ejecuta añadiendo `--confirmado "<lo que dijo>"`. Cada decisión queda en `progress/dev-confirmations.md`. Las enmiendas de tests que no cambian lo que el spec espera (tipos, fixtures, aserciones mal acotadas) las hace el agente solo y las revisa `sdd-diff-reviewer`.

### Por qué así

- **Roles con contexto limpio** (`.harness/roles/`): el crítico del spec, el autor de tests y el revisor del diff no ven el trabajo de quien les precede, así no comparten sus puntos ciegos. En Claude Code se instalan como subagentes (`.claude/agents/sdd-*.md`); en otros agentes, como una sesión nueva con el prompt del rol.
- **Crítica que converge:** el crítico solo marca como ❓ lo que únicamente puede decidir el dev (máximo 5 por ronda); los detalles van como `⚠️ menor` con su propuesta. Aceptar una propuesta como ⚠️ no cambia el acceptance. Si se reescribe, la ronda 2 solo verifica. No hay ronda 3: el dev sella con `critique <id> --sellar`.
- **Crítica que caduca:** la crítica adversarial va en su propio fichero con el hash del acceptance revisado. Si el acceptance cambia, `answer` y `approve` la rechazan hasta repetirla. Ningún comando puede probar quién la escribió, pero hacerla en la misma pasada que la entrevista deja de ser el camino fácil.
- **Test-first, no TDD estricto:** tests de aceptación escritos antes y sin ver la implementación, comprobados en rojo y congelados por hash. Así el agente que implementa no puede ajustar los tests a su código.
- **Gate `acceptance`:** en `--verify` los tests congelados se ejecutan siempre con su comando, aunque la suite del repo no los recoja (p. ej. tests de Python en un monorepo cuya suite es `pnpm test`).
- **Hook guard** (Claude Code): bloquea en el momento las ediciones fuera de fase o de scope, y las de `spec.json` y gates. `rules.guard` en `spec.json`: `block` | `warn` | `off`.
- **Mutation testing** (opcional): añade un gate no bloqueante, p. ej. `{ "name": "mutation", "cmd": "npx stryker run", "blocking": false }`, para medir si los tests detectan bugs de verdad.

### Configuración (`spec.json` → `rules`)

| Regla | Por defecto | |
|--|--|--|
| `test_first` | `true` | Fase de tests de aceptación antes de implementar |
| `adversarial_review` | `true` | `answer` exige la revisión adversarial cerrada |
| `diff_review` | `true` | `done` exige la revisión del diff |
| `max_active_features` | `1` | Features abiertas a la vez (`spec.mjs max-active <n>`); en paralelo, scopes sin solapar y commits por feature |
| `test_patterns` | `**/*.test.*`, `tests/**`… | Qué cuenta como test |
| `guard` | `block` | Modo del hook |
| `trunk` | `main` | Rama de trabajo |

Por feature: `dependencies`, `scope`, `test_support` (fixtures que se pueden escribir en la fase de tests).

## Sonidos (opcional)

`npx -y github:madgIitch/SDDHarness sounds` añade a tu `~/.claude/settings.json` (de usuario, sirve para todos los proyectos) un hook **Stop** que suena al terminar una tarea y otro **Notification** que suena cuando Claude necesita tu permiso o tu respuesta.

- Funciona en Linux (PipeWire/PulseAudio, NixOS incluido), Windows y macOS.
- Sustituye los hooks de sonido que ya tuvieras, para que no suene dos veces, y deja copia en `settings.json.bak`.
- Otro sonido: variables `SDDHARNESS_SOUND_DONE` / `SDDHARNESS_SOUND_ATTENTION` con la ruta del archivo.
- `sounds off` lo quita. Abre `/hooks` o reinicia Claude Code para que cargue los cambios.

## Desarrollo

```bash
npm test
```
